//! Decides whether a new snapshot is worth sending. Keeps pipe traffic and app-side
//! rendering proportional to actual movement instead of frame rate.

use std::time::{Duration, Instant};

use game_maps_protocol::{append_line, AgentMessage, CameraView, CompanionStatus, Creature, Marker, SnapshotUpdate, Vec3, WorldSnapshot};

/// How long the app goes without hearing from a game where nothing changes.
const HEARTBEAT: Duration = Duration::from_secs(1);
/// Minimum movement (world units) before position updates are sent.
const LOCAL_MOVE_EPSILON: f32 = 0.02;
const REMOTE_MOVE_EPSILON: f32 = 0.05;
/// Markers (companions, vehicles) are drawn as icons; sub-meter moves don't matter.
const MARKER_MOVE_EPSILON: f32 = 0.5;
/// Creatures are dots on the map: a meter of movement is enough to redraw.
const CREATURE_MOVE_EPSILON: f32 = 1.0;
/// cos(~1.8°): smaller heading changes are not worth a message.
const FORWARD_DOT_THRESHOLD: f32 = 0.9995;
/// Share of a stat's full value it has to change by: they're drawn as short bars.
const STAT_EPSILON: f32 = 0.005;

/// What one connected app has been told of the world. Lives on the pipe's thread: the game's
/// only takes the samples.
#[derive(Default)]
pub struct Stream {
    sent: Option<WorldSnapshot>,
    sent_at: Option<Instant>,
}

impl Stream {
    /// Adds to `buf` what the app has to hear about `sample`, taken at `now`, if anything:
    /// all of it the first time and when the world changed, otherwise what changed.
    pub fn write(&mut self, mut sample: WorldSnapshot, now: Instant, buf: &mut Vec<u8>) {
        sample.sanitize();
        let Some(prev) = self.sent.as_mut().filter(|prev| !world_changed(prev, &sample)) else {
            let message = AgentMessage::Snapshot(Box::new(sample));
            append_line(&message, buf);
            if let AgentMessage::Snapshot(sample) = message {
                self.sent = Some(*sample);
            }
            self.sent_at = Some(now);
            return;
        };
        let live = live_changed(prev, &sample);
        // Lists that didn't change stay as sent: they're compared with what the app has, so
        // small moves add up instead of going unnoticed.
        let markers = markers_changed(&prev.markers, &sample.markers).then_some(sample.markers);
        let creatures = creatures_changed(&prev.creatures, &sample.creatures).then_some(sample.creatures);
        let progress = (prev.progress != sample.progress).then_some(sample.progress);
        let visited = (prev.visited != sample.visited).then_some(sample.visited);
        let lists = markers.is_some() || creatures.is_some() || progress.is_some() || visited.is_some();
        if !live && !lists && self.sent_at.is_some_and(|t| now - t < HEARTBEAT) {
            return;
        }
        let message = AgentMessage::SnapshotUpdate(Box::new(SnapshotUpdate {
            frame: sample.frame,
            local: sample.local,
            others: sample.others,
            markers,
            creatures,
            companions: sample.companions,
            environment: sample.environment,
            dropped_bag: sample.dropped_bag,
            dying: sample.dying,
            indoors: sample.indoors,
            progress,
            visited,
        }));
        append_line(&message, buf);
        if let AgentMessage::SnapshotUpdate(update) = message {
            update.apply(prev);
        }
        self.sent_at = Some(now);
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
                || forward_changed(Some(a.forward), Some(b.forward))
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
        stream.write(sample.clone(), now, &mut buf);
        (!buf.is_empty()).then(|| decode_line(&buf).expect("one message"))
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
            local: Some(LocalPlayer { position: pos, forward: Some(fwd), layer: WorldLayer::Surface, camera: None, color: None, character: None }),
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
