//! Decides whether a new snapshot is worth sending. Keeps pipe traffic and app-side
//! rendering proportional to actual movement instead of frame rate.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use game_maps_protocol::{append_line, AgentMessage, CameraView, CompanionStatus, Creature, CreatureMove, Marker, SnapshotUpdate, Vec3, WorldSnapshot};

use crate::sample::Sample;

/// How long the app goes without hearing from a game where nothing changes.
const HEARTBEAT: Duration = Duration::from_secs(1);
/// Minimum movement (world units) before position updates are sent.
const LOCAL_MOVE_EPSILON: f32 = 0.02;
const REMOTE_MOVE_EPSILON: f32 = 0.05;
/// Markers (companions, vehicles) are drawn as icons; sub-meter moves don't matter.
const MARKER_MOVE_EPSILON: f32 = 0.5;
/// Creatures are dots on the map: a meter of movement is enough to redraw.
const CREATURE_MOVE_EPSILON: f32 = 1.0;
/// Over the game they're seen from up close: those within `NEAR_CREATURES` (the most the
/// danger alert reaches) are also told of on their own when they move this much.
const NEAR_CREATURE_MOVE_EPSILON: f32 = 0.01;
const NEAR_CREATURES: f32 = 100.0;
/// cos(~1.8°): smaller heading changes are not worth a message.
const FORWARD_DOT_THRESHOLD: f32 = 0.9995;
/// How far the camera's forward vector has to go: about a pixel in the middle of a 1080p
/// screen. Markers over the game show every turn of it.
const CAMERA_TURN_EPSILON: f32 = 0.001;
/// Share of a stat's full value it has to change by: they're drawn as short bars.
const STAT_EPSILON: f32 = 0.005;

/// What one connected app has been told of the world. Lives on the pipe's thread: the game's
/// only takes the samples.
#[derive(Default)]
pub struct Stream {
    sent: Option<WorldSnapshot>,
    sent_at: Option<Instant>,
    /// Where the app has the creatures it was told of on their own since `sent.creatures`.
    moved: HashMap<String, Vec3>,
    /// The last sample's lists. The same ones again have been compared with `sent` already;
    /// held on to, so that no new list can be made where one of them was.
    seen: Sample,
}

impl Stream {
    /// Adds to `buf` what the app has to hear about `sample`, taken at `now`, if anything:
    /// all of it the first time and when the world changed, otherwise what changed.
    pub fn write(&mut self, mut sample: Sample, now: Instant, buf: &mut Vec<u8>) {
        let mut live = std::mem::take(&mut sample.live);
        live.sanitize();
        let seen = std::mem::replace(&mut self.seen, sample);
        let sample = &self.seen;
        let markers = || finite(&sample.markers, |m| m.position);
        let creatures = finite(&sample.creatures, |c| c.position);
        let visited = || finite(&sample.visited, |&p| p);
        let Some(prev) = self.sent.as_mut().filter(|prev| !world_changed(prev, &live)) else {
            let whole = WorldSnapshot { markers: markers().into_owned(), creatures: creatures.into_owned(), progress: sample.progress.to_vec(), visited: visited().into_owned(), ..live };
            let message = AgentMessage::Snapshot(Box::new(whole));
            append_line(&message, buf);
            if let AgentMessage::Snapshot(whole) = message {
                self.sent = Some(*whole);
            }
            self.moved.clear();
            self.sent_at = Some(now);
            return;
        };
        let live_changed = live_changed(prev, &live);
        // Lists that didn't change stay as sent: they're compared with what the app has, so
        // small moves add up instead of going unnoticed.
        let markers = (!Arc::ptr_eq(&seen.markers, &sample.markers)).then(markers).filter(|m| markers_changed(&prev.markers, m)).map(Cow::into_owned);
        let progress = (!Arc::ptr_eq(&seen.progress, &sample.progress) && prev.progress[..] != sample.progress[..]).then(|| sample.progress.to_vec());
        let visited = (!Arc::ptr_eq(&seen.visited, &sample.visited)).then(visited).filter(|v| prev.visited[..] != v[..]).map(Cow::into_owned);
        let creatures_changed = !Arc::ptr_eq(&seen.creatures, &sample.creatures) && creatures_changed(&prev.creatures, &creatures);
        let moves = match &live.local {
            // The same list too: the player may have come nearer to what's in it.
            Some(local) if !creatures_changed => moves(&prev.creatures, &self.moved, &creatures, local.position),
            _ => Vec::new(),
        };
        let creatures = creatures_changed.then(|| creatures.into_owned());
        let lists = markers.is_some() || creatures.is_some() || !moves.is_empty() || progress.is_some() || visited.is_some();
        if !live_changed && !lists && self.sent_at.is_some_and(|t| now - t < HEARTBEAT) {
            return;
        }
        let message = AgentMessage::SnapshotUpdate(Box::new(SnapshotUpdate {
            frame: live.frame,
            local: live.local,
            others: live.others,
            markers,
            creatures,
            companions: live.companions,
            environment: live.environment,
            dropped_bag: live.dropped_bag,
            dying: live.dying,
            indoors: live.indoors,
            progress,
            visited,
            moves,
        }));
        append_line(&message, buf);
        if let AgentMessage::SnapshotUpdate(mut update) = message {
            // Kept apart, so that the list is still sent once something has gone a meter
            // since the last one.
            if update.creatures.is_some() {
                self.moved.clear();
            }
            self.moved.extend(update.moves.drain(..).map(|m| (m.id, m.position)));
            update.apply(prev);
        }
        self.sent_at = Some(now);
    }
}

/// `list` without what has a position that isn't a number, as [`WorldSnapshot::sanitize`]
/// leaves it: mostly the list itself.
fn finite<T: Clone>(list: &[T], position: impl Fn(&T) -> Vec3) -> Cow<'_, [T]> {
    if list.iter().all(|item| position(item).is_finite()) {
        Cow::Borrowed(list)
    } else {
        Cow::Owned(list.iter().filter(|item| position(item).is_finite()).cloned().collect())
    }
}

/// Whether what every [`SnapshotUpdate`] carries changed.
///
/// [`SnapshotUpdate`]: game_maps_protocol::SnapshotUpdate
fn live_changed(prev: &WorldSnapshot, next: &WorldSnapshot) -> bool {
    let local_changed = match (&prev.local, &next.local) {
        (None, None) => false,
        (Some(a), Some(b)) => {
            a.layer != b.layer
                || a.color != b.color
                || a.character != b.character
                || a.scene != b.scene
                || a.position.distance_sq(b.position) > LOCAL_MOVE_EPSILON * LOCAL_MOVE_EPSILON
                || forward_changed(a.forward, b.forward)
                || camera_changed(a.camera.as_ref(), b.camera.as_ref())
        }
        _ => true,
    };
    local_changed
        || prev.dying != next.dying
        || prev.indoors != next.indoors
        || prev.companions.len() != next.companions.len()
        || prev.companions.iter().zip(&next.companions).any(|(a, b)| companion_changed(a, b))
        || prev.environment != next.environment
        || moved(prev.dropped_bag, next.dropped_bag, REMOTE_MOVE_EPSILON)
        || prev.others.len() != next.others.len()
        || prev.others.iter().zip(&next.others).any(|(a, b)| {
            a.id != b.id
                || a.name != b.name
                || a.color != b.color
                || a.character != b.character
                || a.position.distance_sq(b.position) > REMOTE_MOVE_EPSILON * REMOTE_MOVE_EPSILON
                || forward_changed(a.forward, b.forward)
        })
}

/// Whether this needs a whole snapshot: entering or leaving a world (the app starts over
/// from the one it gets then), changing session, or the game's interface in other colors.
fn world_changed(prev: &WorldSnapshot, next: &WorldSnapshot) -> bool {
    prev.local.is_some() != next.local.is_some() || prev.session != next.session || prev.world != next.world || prev.palette != next.palette
}

/// Whether something that may or may not be there came, went or moved more than `epsilon`.
fn moved(a: Option<Vec3>, b: Option<Vec3>, epsilon: f32) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.distance_sq(b) > epsilon * epsilon,
        (a, b) => a.is_some() != b.is_some(),
    }
}

fn companion_changed(a: &CompanionStatus, b: &CompanionStatus) -> bool {
    (&a.id, &a.name, a.alive, a.injured, &a.activity) != (&b.id, &b.name, b.alive, b.injured, &b.activity)
        || moved(a.position, b.position, MARKER_MOVE_EPSILON)
        || a.stats.len() != b.stats.len()
        || a.stats.iter().zip(&b.stats).any(|(a, b)| a.name != b.name || a.max != b.max || (a.value - b.value).abs() > STAT_EPSILON * a.max.abs())
}

fn creatures_changed(prev: &[Creature], next: &[Creature]) -> bool {
    prev.len() != next.len()
        || prev
            .iter()
            .zip(next)
            .any(|(a, b)| a.id != b.id || a.kind != b.kind || a.position.distance_sq(b.position) > CREATURE_MOVE_EPSILON * CREATURE_MOVE_EPSILON)
}

/// The creatures near `player` that moved since the app was last told where they are: by the
/// list in `sent`, or on their own since, in `moved`. Both lists are of the same creatures.
fn moves(sent: &[Creature], moved: &HashMap<String, Vec3>, now: &[Creature], player: Vec3) -> Vec<CreatureMove> {
    sent.iter()
        .zip(now)
        .filter(|(_, c)| c.position.distance_sq(player) <= NEAR_CREATURES * NEAR_CREATURES)
        .filter(|(was, c)| moved.get(&c.id).unwrap_or(&was.position).distance_sq(c.position) > NEAR_CREATURE_MOVE_EPSILON * NEAR_CREATURE_MOVE_EPSILON)
        .map(|(_, c)| CreatureMove { id: c.id.clone(), position: c.position })
        .collect()
}

fn markers_changed(prev: &[Marker], next: &[Marker]) -> bool {
    prev.len() != next.len()
        || prev.iter().zip(next).any(|(a, b)| {
            a.id != b.id
                || a.label != b.label
                || a.icon != b.icon
                || a.appearance != b.appearance
                || a.position.distance_sq(b.position) > MARKER_MOVE_EPSILON * MARKER_MOVE_EPSILON
        })
}

#[cfg(test)]
fn has_meaningful_change(prev: &WorldSnapshot, next: &WorldSnapshot) -> bool {
    live_changed(prev, next) || world_changed(prev, next) || creatures_changed(&prev.creatures, &next.creatures) || markers_changed(&prev.markers, &next.markers)
}

/// Camera moves or turns matter for waypoints drawn over the game (pitch included,
/// which the player's heading doesn't capture).
fn camera_changed(a: Option<&CameraView>, b: Option<&CameraView>) -> bool {
    match (a, b) {
        (None, None) => false,
        (Some(a), Some(b)) => {
            a.position.distance_sq(b.position) > LOCAL_MOVE_EPSILON * LOCAL_MOVE_EPSILON
                || a.forward.distance_sq(b.forward) > CAMERA_TURN_EPSILON * CAMERA_TURN_EPSILON
                || (a.fov_y - b.fov_y).abs() > 0.5
        }
        _ => true,
    }
}

fn forward_changed(a: Option<Vec3>, b: Option<Vec3>) -> bool {
    match (a, b) {
        (None, None) => false,
        (Some(a), Some(b)) => {
            let la_sq = a.x * a.x + a.y * a.y + a.z * a.z;
            let lb_sq = b.x * b.x + b.y * b.y + b.z * b.z;
            if la_sq == 0.0 || lb_sq == 0.0 {
                return (la_sq == 0.0) != (lb_sq == 0.0);
            }
            let dot = a.x * b.x + a.y * b.y + a.z * b.z;
            dot <= 0.0 || dot * dot < (FORWARD_DOT_THRESHOLD * FORWARD_DOT_THRESHOLD) * la_sq * lb_sq
        }
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use game_maps_protocol::{decode_line, CompanionStat, CreatureKind, GameWorld, LocalPlayer, MarkerAppearance, MarkerKind, RemotePlayer, WorldKind, WorldLayer};

    /// What `stream` has to say about `sample`.
    fn said(stream: &mut Stream, sample: &WorldSnapshot, now: Instant) -> Option<AgentMessage> {
        let mut buf = Vec::new();
        stream.write(sample.clone().into(), now, &mut buf);
        (!buf.is_empty()).then(|| decode_line(&buf).expect("one message"))
    }

    /// The update `stream` has to send about `sample`, if any.
    fn update(stream: &mut Stream, sample: &Sample, now: Instant) -> Option<SnapshotUpdate> {
        let mut buf = Vec::new();
        stream.write(sample.clone(), now, &mut buf);
        (!buf.is_empty()).then(|| match decode_line(&buf) {
            Ok(AgentMessage::SnapshotUpdate(update)) => *update,
            other => panic!("an update, not {other:?}"),
        })
    }

    fn ant(id: &str, x: f32) -> Creature {
        Creature { id: id.into(), kind: CreatureKind::Hostile, name: "Ant".into(), species: None, position: Vec3::new(x, 0.0, 0.0) }
    }

    fn pin(id: &str, x: f32) -> Marker {
        Marker { id: id.into(), kind: MarkerKind::Locator, label: None, translate_label: false, appearance: None, icon: None, position: Vec3::new(x, 0.0, 0.0) }
    }

    #[test]
    fn a_shared_list_is_told_of_once_and_a_new_one_only_where_it_differs() {
        let (mut stream, now) = (Stream::default(), Instant::now());
        let mut sample = Sample::from(snap(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0)));
        stream.write(sample.clone(), now, &mut Vec::new());

        sample.markers = [pin("a", 1.0)].into();
        sample.creatures = [ant("b", 500.0)].into();
        sample.progress = ["boss".to_owned()].into();
        sample.visited = [Vec3::ZERO].into();
        let told = update(&mut stream, &sample, now).expect("new lists");
        assert_eq!((told.markers.unwrap().len(), told.creatures.unwrap().len(), told.progress.unwrap().len(), told.visited.unwrap().len()), (1, 1, 1, 1));
        assert_eq!(update(&mut stream, &sample, now), None, "the same lists");

        // Read again with nothing new in them.
        sample.markers = [pin("a", 1.2)].into();
        sample.creatures = [ant("b", 500.5)].into();
        sample.progress = ["boss".to_owned()].into();
        sample.visited = [Vec3::ZERO].into();
        assert_eq!(update(&mut stream, &sample, now), None, "equal lists");
        // Small moves still add up from what the app has, not from the list before.
        sample.markers = [pin("a", 1.6)].into();
        let told = update(&mut stream, &sample, now).expect("a marker that moved");
        assert!(told.markers.is_some() && told.creatures.is_none() && told.progress.is_none() && told.visited.is_none());

        sample.markers = Arc::default();
        assert_eq!(update(&mut stream, &sample, now).expect("a marker gone").markers, Some(vec![]));
    }

    #[test]
    fn a_shared_creature_is_told_of_once_the_player_is_near_it() {
        let (mut stream, now) = (Stream::default(), Instant::now());
        let at = |x: f32, creatures: Arc<[Creature]>| Sample { creatures, ..snap(Vec3::new(x, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0)).into() };
        stream.write(at(0.0, [ant("a", 150.0)].into()), now, &mut Vec::new());
        // Half a meter on, which is too little for the map and too far away to see.
        let moved: Arc<[Creature]> = [ant("a", 150.5)].into();
        assert_eq!(update(&mut stream, &at(0.0, moved.clone()), now), None);
        // The same list, from up close.
        let told = update(&mut stream, &at(100.0, moved.clone()), now).expect("the player moved");
        assert_eq!(told.moves, [CreatureMove { id: "a".into(), position: Vec3::new(150.5, 0.0, 0.0) }]);
        assert_eq!(update(&mut stream, &at(100.0, moved), now), None);
    }

    #[test]
    fn what_has_no_place_is_left_out_of_every_list() {
        let (mut stream, now) = (Stream::default(), Instant::now());
        let nowhere = Vec3::new(f32::NAN, 0.0, 0.0);
        let lists = |sample: Sample| Sample {
            markers: [pin("nowhere", f32::NAN), pin("a", 1.0)].into(),
            creatures: [ant("nowhere", f32::INFINITY), ant("b", 1.0)].into(),
            visited: [nowhere, Vec3::ZERO].into(),
            ..sample
        };
        let mut buf = Vec::new();
        stream.write(lists(snap(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0)).into()), now, &mut buf);
        let Ok(AgentMessage::Snapshot(whole)) = decode_line(&buf) else { panic!("a whole snapshot first") };
        assert_eq!((whole.markers.len(), whole.creatures.len(), whole.visited.len()), (1, 1, 1));
        assert_eq!((&*whole.markers[0].id, &*whole.creatures[0].id), ("a", "b"));
        // Read again: what's left of the lists is still the same.
        assert_eq!(update(&mut stream, &lists(snap(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0)).into()), now), None);
    }

    #[test]
    fn the_app_ends_up_with_every_sample() {
        let (mut stream, start) = (Stream::default(), Instant::now());
        let world = |id: &str| Some(GameWorld { id: id.into(), name: None, kind: WorldKind::SinglePlayer });
        let mut sample = WorldSnapshot { world: world("a"), visited: vec![Vec3::ZERO], ..snap(Vec3::new(1.0, 1.0, 1.0), Vec3::new(0.0, 0.0, 1.0)) };
        let Some(AgentMessage::Snapshot(first)) = said(&mut stream, &sample, start) else { panic!("a whole snapshot first") };
        let mut app = *first;
        assert_eq!(app, sample);

        // Nothing changed: quiet until the heartbeat.
        assert_eq!(said(&mut stream, &sample, start + HEARTBEAT / 2), None);
        assert!(matches!(said(&mut stream, &sample, start + HEARTBEAT), Some(AgentMessage::SnapshotUpdate(u)) if u.visited.is_none()));

        sample.local.as_mut().unwrap().position.x = 9.0;
        sample.creatures.push(Creature { id: "c".into(), kind: CreatureKind::Animal, name: "Deer".into(), species: None, position: Vec3::ZERO });
        let Some(AgentMessage::SnapshotUpdate(update)) = said(&mut stream, &sample, start + HEARTBEAT) else { panic!("an update") };
        assert!(update.visited.is_none() && update.markers.is_none());
        update.apply(&mut app);
        assert_eq!(app, sample);

        sample.world = world("b");
        assert!(matches!(said(&mut stream, &sample, start + HEARTBEAT), Some(AgentMessage::Snapshot(_))));
    }

    #[test]
    fn small_moves_add_up() {
        let (mut stream, start) = (Stream::default(), Instant::now());
        let at = |x: f32| snap(Vec3::new(x, 1.0, 1.0), Vec3::new(0.0, 0.0, 1.0));
        said(&mut stream, &at(1.0), start);
        assert_eq!(said(&mut stream, &at(1.015), start), None);
        assert!(said(&mut stream, &at(1.03), start).is_some());
    }

    #[test]
    fn companions_are_not_sent_for_every_breath_they_take() {
        let companion = |x: f32, health: f32| WorldSnapshot {
            companions: vec![CompanionStatus {
                id: "kelvin".into(),
                name: "Kelvin".into(),
                position: Some(Vec3::new(x, 0.0, 0.0)),
                alive: true,
                stats: vec![CompanionStat { name: "Health".into(), value: health, max: 100.0 }],
                ..Default::default()
            }],
            ..Default::default()
        };
        let a = companion(1.0, 90.0);
        assert!(!live_changed(&a, &companion(1.2, 90.3)));
        assert!(live_changed(&a, &companion(2.0, 90.0)));
        assert!(live_changed(&a, &companion(1.0, 89.0)));
        let mut down = a.clone();
        down.companions[0].injured = true;
        assert!(live_changed(&a, &down));
        let bag = |x: f32| WorldSnapshot { dropped_bag: Some(Vec3::new(x, 0.0, 0.0)), ..Default::default() };
        assert!(!live_changed(&bag(1.0), &bag(1.01)));
        assert!(live_changed(&bag(1.0), &bag(2.0)) && live_changed(&bag(1.0), &WorldSnapshot::default()));
    }

    fn snap(pos: Vec3, fwd: Vec3) -> WorldSnapshot {
        WorldSnapshot {
            frame: 0,
            local: Some(LocalPlayer { position: pos, forward: Some(fwd), layer: WorldLayer::Surface, camera: None, color: None, character: None, scene: None }),
            others: vec![],
            markers: vec![],
            creatures: vec![],
            session: None,
            world: None,
            ..Default::default()
        }
    }

    #[test]
    fn looking_around_only_needs_an_update() {
        let a = snap(Vec3::new(1.0, 1.0, 1.0), Vec3::new(0.0, 0.0, 1.0));
        let b = snap(Vec3::new(1.0, 1.0, 1.0), Vec3::new(1.0, 0.0, 0.0));
        assert!(live_changed(&a, &b));
        assert!(!world_changed(&a, &b));
        assert!(!markers_changed(&a.markers, &b.markers));
        assert!(!creatures_changed(&a.creatures, &b.creatures));
    }

    #[test]
    fn entering_a_world_needs_a_whole_snapshot() {
        let a = snap(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0));
        assert!(world_changed(&WorldSnapshot::default(), &a));
        assert!(world_changed(&a, &WorldSnapshot::default()));
    }

    #[test]
    fn creatures_moving_a_meter_are_sent() {
        let a = snap(Vec3::new(1.0, 1.0, 1.0), Vec3::new(0.0, 0.0, 1.0));
        let mut b = a.clone();
        b.creatures.push(Creature { id: "actor:1".into(), kind: CreatureKind::Animal, name: "Deer".into(), species: None, position: Vec3::ZERO });
        assert!(has_meaningful_change(&a, &b));
        let mut c = b.clone();
        c.creatures[0].position.x = 0.5;
        assert!(!has_meaningful_change(&b, &c));
        c.creatures[0].position.x = 1.5;
        assert!(has_meaningful_change(&b, &c));
    }

    #[test]
    fn creatures_up_close_are_followed_between_lists() {
        let (mut stream, now) = (Stream::default(), Instant::now());
        let at = |near: f32, far: f32| WorldSnapshot {
            creatures: [("near", near), ("far", 120.0 + far)]
                .map(|(id, x)| Creature { id: id.into(), kind: CreatureKind::Hostile, name: "Ant".into(), species: None, position: Vec3::new(x, 0.0, 0.0) })
                .into(),
            ..snap(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0))
        };
        let mut app = at(1.0, 0.0);
        let mut step = |near: f32, far: f32| {
            let Some(AgentMessage::SnapshotUpdate(update)) = said(&mut stream, &at(near, far), now) else { return None };
            let told = (update.creatures.is_some(), update.moves.len());
            update.apply(&mut app);
            Some((told, app.creatures[0].position.x))
        };
        step(1.0, 0.0);
        // Too little to see, and too far away for it to matter.
        assert_eq!(step(1.005, 0.5), None);
        assert_eq!(step(1.1, 0.5), Some(((false, 1), 1.1)));
        assert_eq!(step(1.1, 0.5), None);
        assert_eq!(step(1.6, 0.5), Some(((false, 1), 1.6)));
        // A meter since the last list: the map hears of it, as it always did.
        assert_eq!(step(2.1, 0.5), Some(((true, 0), 2.1)));
        assert_eq!(step(2.2, 0.5), Some(((false, 1), 2.2)));
        // Back to where that list had it: that's news as well.
        assert_eq!(step(2.1, 0.5), Some(((false, 1), 2.1)));
    }

    #[test]
    fn the_camera_is_followed_closer_than_the_heading() {
        let looking = |x: f32| {
            let mut s = snap(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0));
            s.local.as_mut().unwrap().camera = Some(CameraView { position: Vec3::ZERO, forward: Vec3::new(x, 0.0, 1.0), up: Vec3::new(0.0, 1.0, 0.0), fov_y: 60.0, aspect: 1.8 });
            s
        };
        assert!(!live_changed(&looking(0.0), &looking(0.0005)));
        assert!(live_changed(&looking(0.0), &looking(0.002)));
    }

    #[test]
    fn tiny_jitter_is_ignored() {
        let a = snap(Vec3::new(10.0, 5.0, 10.0), Vec3::new(0.0, 0.0, 1.0));
        let b = snap(Vec3::new(10.01, 5.0, 10.0), Vec3::new(0.0, 0.0, 1.0));
        assert!(!has_meaningful_change(&a, &b));
    }

    #[test]
    fn movement_and_turning_are_sent() {
        let a = snap(Vec3::new(10.0, 5.0, 10.0), Vec3::new(0.0, 0.0, 1.0));
        assert!(has_meaningful_change(&a, &snap(Vec3::new(10.1, 5.0, 10.0), Vec3::new(0.0, 0.0, 1.0))));
        assert!(has_meaningful_change(&a, &snap(Vec3::new(10.0, 5.0, 10.0), Vec3::new(0.1, 0.0, 1.0))));
    }

    #[test]
    fn entering_world_or_layer_change_is_sent() {
        let a = snap(Vec3::new(1.0, 1.0, 1.0), Vec3::new(0.0, 0.0, 1.0));
        assert!(has_meaningful_change(&WorldSnapshot::default(), &a));
        let mut b = a.clone();
        b.local.as_mut().unwrap().layer = WorldLayer::Caves;
        assert!(has_meaningful_change(&a, &b));
    }

    #[test]
    fn changing_the_local_player_color_updates_a_stationary_marker() {
        let a = snap(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0));
        let mut b = a.clone();
        b.local.as_mut().unwrap().color = Some([140, 50, 180]);
        assert!(has_meaningful_change(&a, &b));
        assert!(!has_meaningful_change(&b, &b.clone()));
        assert!(has_meaningful_change(&b, &a));
    }

    #[test]
    fn markers_given_another_look_are_sent() {
        let look = |variant| MarkerAppearance { group: "MarkerBuilding".into(), variant, color_variant: 0, color: None };
        let marker = Marker { id: "hud:1".into(), kind: MarkerKind::Locator, label: Some("Home".into()), translate_label: false, appearance: Some(look(-1)), icon: None, position: Vec3::ZERO };
        let a = vec![marker.clone()];
        assert!(!markers_changed(&a, &a.clone()));
        assert!(markers_changed(&a, &[Marker { appearance: Some(look(1)), ..marker }]));
    }

    #[test]
    fn remote_player_join_and_move_are_sent() {
        let a = snap(Vec3::new(1.0, 1.0, 1.0), Vec3::new(0.0, 0.0, 1.0));
        let mut b = a.clone();
        b.others.push(RemotePlayer { id: "1".into(), name: "A".into(), color: None, character: None, position: Vec3::ZERO, forward: None });
        assert!(has_meaningful_change(&a, &b));
        let mut c = b.clone();
        c.others[0].position.x = 1.0;
        assert!(has_meaningful_change(&b, &c));
        assert!(!has_meaningful_change(&b, &b.clone()));
    }
}
