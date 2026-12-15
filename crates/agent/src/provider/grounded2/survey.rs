//! Mirror a single tracked harvest into the game's survey. The player owns every
//! other slot. Only handles returned by this world's survey component can be sent.

use std::sync::Arc;
use std::task::Poll;
use std::time::{Duration, Instant};

use unreal_runtime::{Args, FName, Function, Obj, Property, TArray, Unreal};

use crate::unreal::UeCx;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(C)]
struct Row {
    table: Obj,
    name: FName,
}

/// The game supplies both the row and the network data. Never construct these
/// from text or derive the network representation ourselves.
#[derive(Clone, Copy)]
#[repr(C)]
struct NetRow {
    row: Row,
    network: [std::mem::MaybeUninit<u8>; 24],
}

pub struct SurveyMembers {
    component: Arc<Function>,
    available: Arc<Function>,
    convert: Arc<Function>,
    spyglass: Arc<Function>,
    unlocked: Arc<Function>,
    enabled: Arc<Function>,
    surveyed: Property,
    can_add: Arc<Function>,
    add: Arc<Function>,
    remove: Arc<Function>,
}

impl SurveyMembers {
    pub fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let statics = ue.find_struct("/Script/Maine.SurvivalGameplayStatics")?;
        let state = ue.find_struct("/Script/Maine.SurvivalPlayerState")?;
        let survey = ue.find_struct("/Script/Maine.ResourceSurveyComponent")?;
        let spyglass = ue.find_struct("/Script/Maine.SpyGlassComponent")?;
        let row = ue.find_struct("/Script/Engine.DataTableRowHandle")?;
        let net = ue.find_struct("/Script/OEIOnlineSubsystemUtils.DataTableRowHandle_NetCrc32")?;
        // SAFETY: both objects above were resolved as live script structs.
        if unsafe { ue.struct_size(row) != size_of::<Row>() || ue.struct_size(net) != size_of::<NetRow>() } {
            return Err(unreal_runtime::Error::Type("unexpected resource row layout".into()));
        }
        Ok(Self {
            component: ue.function(statics, "GetResourceSurveyComponent")?,
            available: ue.function(survey, "GetSurveyableItems")?,
            convert: ue.function(statics, "DataTableArrayToNetCrc")?,
            spyglass: ue.function(ue.find_struct("/Script/Maine.SurvivalCharacter")?, "GetSpyGlassComponent")?,
            unlocked: ue.function(spyglass, "IsResourceSurveyingUnlocked")?,
            enabled: ue.function(state, "IsSpyGlassResourceSurveyingEnabled")?,
            surveyed: ue.property_of(state, "SurveyedResources", "Array<Struct<DataTableRowHandle_NetCrc32>>")?,
            can_add: ue.function(state, "CanAddSurveyedResource")?,
            add: ue.function(state, "ServerAddSurveyedResource")?,
            remove: ue.function(state, "ServerRemoveSurveyedResource")?,
        })
    }
}

const CONFIRM_WAIT: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy)]
struct Change {
    row: Row,
    adding: bool,
    sent: Instant,
}

#[derive(Default)]
pub struct Survey {
    player: Option<Obj>,
    /// Loaded lazily once per player/world. Only the game knows which resources
    /// are surveyable and how to turn each row into a network handle.
    catalog: Vec<(String, NetRow)>,
    owned: Option<Row>,
    pending: Option<Change>,
}

fn valid_row(name: &str) -> bool {
    !name.is_empty() && name.len() <= 128 && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

impl Survey {
    unsafe fn load(&mut self, cx: &UeCx, m: &SurveyMembers, player: Obj) -> Result<(), String> {
        if !self.catalog.is_empty() {
            return Ok(());
        }
        let mut query = Args::new(&m.component);
        query.set("WorldContextObject", player).map_err(|e| e.to_string())?;
        cx.ue.call(0, &mut query).map_err(|e| e.to_string())?;
        let component = query.get::<Obj>("ReturnValue").map_err(|e| e.to_string())?;
        if component == 0 || !cx.ue.alive(component) {
            return Err("Resource survey is not ready".into());
        }
        let rows = cx.call_get::<TArray<Row>>(component, &m.available).ok_or("Resource survey is not ready")?;
        if !(1..=4096).contains(&rows.as_slice().len()) {
            return Err("No surveyable resources are available yet".into());
        }
        let mut conversion = Args::new(&m.convert);
        conversion.set("inArray", rows).map_err(|e| e.to_string())?;
        cx.ue.call(0, &mut conversion).map_err(|e| e.to_string())?;
        let handles = conversion.get::<TArray<NetRow>>("ReturnValue").map_err(|e| e.to_string())?;
        let results = handles.as_slice();
        if results.len() != rows.as_slice().len() {
            return Err("The game could not prepare the survey list".into());
        }
        for handle in results {
            if handle.row.table != 0 && cx.ue.alive(handle.row.table) {
                self.catalog.push((cx.ue.fname(handle.row.name), *handle));
            }
        }
        Ok(())
    }

    unsafe fn request(cx: &UeCx, player: Obj, f: &Function, handle: NetRow) -> Result<(), String> {
        if !cx.ue.alive(handle.row.table) {
            return Err("Resource survey is not ready".into());
        }
        let mut args = Args::new(f);
        args.set("Resource", handle).map_err(|e| e.to_string())?;
        cx.ue.call(player, &mut args).map_err(|e| e.to_string())
    }

    /// Forget the slot as soon as the player clears it in the game. Re-selecting
    /// the same item in PEEP.R later doesn't give the app ownership of it.
    fn observe_rows(&mut self, rows: &[NetRow]) {
        if self.owned.is_some_and(|row| !rows.iter().any(|h| h.row == row)) {
            self.owned = None;
        }
    }

    pub unsafe fn observe(&mut self, cx: &UeCx, m: &SurveyMembers, player: Obj) {
        if self.player == Some(player) && self.owned.is_some() {
            let current = cx.ue.get::<TArray<NetRow>>(player, &m.surveyed);
            self.observe_rows(current.as_slice());
        }
    }

    fn confirm(&mut self, rows: &[NetRow], now: Instant) -> Result<Poll<()>, String> {
        let Some(change) = self.pending else { return Ok(Poll::Ready(())) };
        let present = rows.iter().any(|h| h.row == change.row);
        if present == change.adding {
            self.pending = None;
            self.owned = change.adding.then_some(change.row);
            return Ok(Poll::Ready(()));
        }
        if now.duration_since(change.sent) >= CONFIRM_WAIT {
            self.pending = None;
            return Err("The game did not confirm resource tracking. Check PEEP.R.".into());
        }
        Ok(Poll::Pending)
    }

    /// Release only a selection actually present on this player's current survey.
    pub unsafe fn leave(&mut self, cx: &UeCx, m: &SurveyMembers, player: Obj) {
        if self.player != Some(player) {
            return;
        }
        let current = cx.ue.get::<TArray<NetRow>>(player, &m.surveyed);
        let rows = current.as_slice();
        let _ = self.confirm(rows, Instant::now());
        // A removal in flight mustn't be repeated.
        if self.pending.take().is_none() {
            if let Some(old) = self.owned.and_then(|row| rows.iter().find(|h| h.row == row).copied()) {
                let _ = Self::request(cx, player, &m.remove, old);
            }
        }
        self.owned = None;
    }

    /// # Safety
    /// Game thread only. `player` and `pawn` belong to the current local player.
    pub unsafe fn follow(&mut self, cx: &UeCx, m: &SurveyMembers, player: Obj, pawn: Obj, want: Option<&str>) -> Result<Poll<()>, String> {
        if self.player != Some(player) {
            let changed = self.pending.is_some();
            *self = Self { player: Some(player), ..Self::default() };
            if changed {
                return Err("Resource survey is not ready".into());
            }
        }
        if want.is_some_and(|name| !valid_row(name)) {
            return Err("Invalid resource name".into());
        }
        let current = cx.ue.get::<TArray<NetRow>>(player, &m.surveyed);
        let selected = current.as_slice();
        if self.confirm(selected, Instant::now())?.is_pending() {
            return Ok(Poll::Pending);
        }
        self.observe_rows(selected);
        let matches = |h: &NetRow| want.is_some_and(|name| cx.ue.fname(h.row.name).eq_ignore_ascii_case(name));
        if let Some(old) = self.owned.and_then(|row| selected.iter().find(|h| h.row == row).copied()) {
            if matches(&old) {
                return Ok(Poll::Ready(()));
            }
            Self::request(cx, player, &m.remove, old)?;
            self.pending = Some(Change { row: old.row, adding: false, sent: Instant::now() });
            return Ok(Poll::Pending);
        }
        let Some(name) = want else { return Ok(Poll::Ready(())) };
        // A matching resource chosen in the game belongs to the player.
        if selected.iter().any(matches) {
            return Ok(Poll::Ready(()));
        }
        let scope = cx.call_get::<Obj>(pawn, &m.spyglass).filter(|s| *s != 0 && cx.ue.alive(*s));
        if scope.and_then(|s| cx.call_bool(s, &m.unlocked)) != Some(true) {
            return Err("Unlock resource surveying in the game to use PEEP.R tracking".into());
        }
        if cx.call_bool(player, &m.enabled) != Some(true) {
            return Err("Turn on resource surveying in PEEP.R to track this in the game".into());
        }
        self.load(cx, m, player)?;
        let handle = self.catalog.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, h)| *h)
            .ok_or("This resource is not available in the game's survey")?;
        if cx.call_bool(player, &m.can_add) != Some(true) {
            return Err("No free survey slots. Free a slot in the game and track again.".into());
        }
        Self::request(cx, player, &m.add, handle)?;
        self.pending = Some(Change { row: handle.row, adding: true, sent: Instant::now() });
        Ok(Poll::Pending)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(table: Obj) -> NetRow {
        NetRow { row: Row { table, name: FName::default() }, network: [std::mem::MaybeUninit::uninit(); 24] }
    }

    #[test]
    fn claims_only_the_confirmed_row_and_waits_for_it_to_clear() {
        let now = Instant::now();
        let (mine, theirs) = (sample(1), sample(2));
        let change = Change { row: mine.row, adding: true, sent: now };
        let mut survey = Survey { pending: Some(change), ..Survey::default() };
        assert!(survey.confirm(&[theirs], now).unwrap().is_pending());
        assert!(survey.owned.is_none());
        assert!(survey.confirm(&[theirs, mine], now).unwrap().is_ready());
        assert_eq!(survey.owned, Some(mine.row));
        survey.pending = Some(Change { row: mine.row, adding: false, sent: now });
        assert!(survey.confirm(&[theirs, mine], now).unwrap().is_pending());
        assert!(survey.confirm(&[theirs], now).unwrap().is_ready());
        assert!(survey.owned.is_none());
    }

    #[test]
    fn a_manually_removed_item_is_not_reclaimed_when_the_player_adds_it_again() {
        let mine = sample(1);
        let mut survey = Survey { owned: Some(mine.row), ..Survey::default() };
        survey.observe_rows(&[]);
        survey.observe_rows(&[mine]);
        assert!(survey.owned.is_none());
    }

    #[test]
    fn timeout_does_not_claim_an_unacknowledged_selection() {
        let now = Instant::now();
        let change = Change { row: sample(1).row, adding: true, sent: now };
        let mut survey = Survey { pending: Some(change), ..Survey::default() };
        assert!(survey.confirm(&[], now + CONFIRM_WAIT).is_err());
        assert!(survey.pending.is_none() && survey.owned.is_none());
    }

    #[test]
    fn accepts_only_single_item_rows() {
        assert!(valid_row("PIneconePiece"));
        assert!(valid_row("UpgradeTier1"));
        for bad in ["", "../Sap", "Sap\0", "Sap,Web", "/Game/Items", &"a".repeat(129)] {
            assert!(!valid_row(bad));
        }
    }
}
