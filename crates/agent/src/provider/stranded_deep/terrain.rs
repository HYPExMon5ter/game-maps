//! Draws a Stranded Deep world from its zones' terrains. Every zone has a square terrain
//! a few hundred meters across, its own heightmap applied whether or not it's been
//! visited. Between them is open ocean with no floor at all, drawn darkening away from the
//! islands.

use crate::rows::fill_rows;
use crate::worldmap::Terrain;

/// `game.json` projects the map onto this square, centered on the world's origin.
pub const MAP_MIN: f32 = -2400.0;
pub const MAP_SIDE: f32 = 4800.0;
/// Pixels per side of the picture: 0.59 m each, where the heightmaps have a sample every
/// 0.98 m. The app cuts it into 32 tiles of 256.
pub const IMAGE_SIDE: usize = 8192;
/// How many pixels to each side the slope of the ground is taken over: a little more than
/// from one sample to the next, between which the ground is flat.
const SLOPE_REACH: usize = 2;
/// Cells per side of `biomes.bin`. Finer would make looking for the nearest one slow.
const BIOME_SIDE: usize = 1024;
/// Cells per side of the open ocean's shading, which changes slowly.
const SEA_SIDE: usize = 1024;
/// Cells per side of the heights the 3D map is made from: 2.3 m each.
const HEIGHT_SIDE: usize = 2048;
/// Past a zone's terrain, the sea floor falls to `NO_FLOOR` over this distance in the 3D
/// map, not in a wall at its edge.
const FLOOR_FALL: f32 = 200.0;

/// The sea's surface (Ceto's ocean sits at 0).
pub const SEA_LEVEL: f32 = 0.0;
/// Where there's no terrain, the sea is at least this deep.
const NO_FLOOR: f32 = -150.0;
/// Biome ids, as `game.json` names them.
pub const LAND: u8 = 1;
pub const SHALLOWS: u8 = 2;
pub const OPEN_SEA: u8 = 3;
pub const DEEP_SEA: u8 = 4;
/// Water up to this deep is wadeable shallows and reef.
const SHALLOWS_DEPTH: f32 = 6.0;
/// Below this the sea is deep, whatever's under it.
const OPEN_SEA_DEPTH: f32 = 60.0;

/// One zone's terrain, read from the game.
pub struct ZoneTerrain {
    /// World position of the heightmap's first sample (the terrain's corner).
    pub origin_x: f32,
    pub origin_z: f32,
    /// World size of the terrain.
    pub size_x: f32,
    pub size_z: f32,
    /// World height of a sample of 0, and how much higher a sample of 1 is.
    pub base_y: f32,
    pub scale_y: f32,
    /// Samples per side.
    pub resolution: usize,
    /// `resolution * resolution` samples from 0 to 1, row-major from the terrain's corner,
    /// rows along z (as `TerrainData.GetHeights` returns them).
    pub heights: Vec<f32>,
    /// A rocky island: bare stone where others have grass.
    pub rocky: bool,
}

impl ZoneTerrain {
    /// World heights along the line at `z`, by x, if the terrain reaches it there.
    fn heights_along(&self, z: f32) -> Option<impl Fn(f32) -> Option<f32> + '_> {
        let n = self.resolution;
        if n < 2 || self.heights.len() != n * n {
            return None;
        }
        let last = (n - 1) as f32;
        let v = (z - self.origin_z) / self.size_z * last;
        if !(0.0..=last).contains(&v) {
            return None;
        }
        let r0 = (v as usize).min(n - 2);
        let fv = v - r0 as f32;
        let (top, bottom) = (&self.heights[r0 * n..][..n], &self.heights[(r0 + 1) * n..][..n]);
        Some(move |x: f32| {
            let u = (x - self.origin_x) / self.size_x * last;
            if !(0.0..=last).contains(&u) {
                return None;
            }
            let c0 = (u as usize).min(n - 2);
            let fu = u - c0 as f32;
            let between = |row: &[f32]| row[c0] * (1.0 - fu) + row[c0 + 1] * fu;
            Some(self.base_y + (between(top) * (1.0 - fv) + between(bottom) * fv) * self.scale_y)
        })
    }
}

impl ZoneTerrain {
    /// How far (x, z) is from the terrain, and its height at the nearest point of it.
    fn nearest(&self, x: f32, z: f32) -> Option<(f32, f32)> {
        let near_x = x.clamp(self.origin_x, self.origin_x + self.size_x);
        let near_z = z.clamp(self.origin_z, self.origin_z + self.size_z);
        let height = self.heights_along(near_z)?(near_x)?;
        Some(((x - near_x).hypot(z - near_z), height))
    }
}

/// Goes over the cells of a `side`-square grid over the whole map (rows from the south)
/// that are on a zone's terrain, with the height in the middle of each.
fn rasterize<T: Send>(grid: &mut [T], side: usize, zones: &[ZoneTerrain], set: impl Fn(&mut T, &ZoneTerrain, f32) + Sync) {
    fill_rows(grid, side, |row, cells| rasterize_row(cells, row, zones, &set));
}

/// [`rasterize`] for one row of the grid.
fn rasterize_row<T>(cells: &mut [T], row: usize, zones: &[ZoneTerrain], set: impl Fn(&mut T, &ZoneTerrain, f32)) {
    let side = cells.len();
    let cell = MAP_SIDE / side as f32;
    let middle = |i: usize| MAP_MIN + (i as f32 + 0.5) * cell;
    let cell_at = |x: f32| (((x - MAP_MIN) / cell).floor().max(0.0) as usize).min(side - 1);
    for zone in zones {
        let Some(height_at) = zone.heights_along(middle(row)) else { continue };
        let (first, last) = (cell_at(zone.origin_x), cell_at(zone.origin_x + zone.size_x));
        for (c, cell) in cells.iter_mut().enumerate().take(last + 1).skip(first) {
            if let Some(height) = height_at(middle(c)) {
                set(cell, zone, height);
            }
        }
    }
}

/// The biome at a height.
pub fn biome_of(height: f32, has_floor: bool) -> u8 {
    let depth = SEA_LEVEL - height;
    if depth < 0.0 {
        LAND
    } else if depth <= SHALLOWS_DEPTH {
        SHALLOWS
    } else if has_floor && depth <= OPEN_SEA_DEPTH {
        OPEN_SEA
    } else {
        DEEP_SEA
    }
}

type Rgb = [f32; 3];

const SHALLOW_WATER: Rgb = [0.42, 0.83, 0.82];
const MID_WATER: Rgb = [0.13, 0.52, 0.68];
const DEEP_WATER: Rgb = [0.043, 0.184, 0.29];
/// The open ocean far from any island (`game.json`'s map background).
const ABYSS: Rgb = [0.016, 0.075, 0.14];
/// The sea darkens from `DEEP_WATER` at an island's drop-off to `ABYSS` over this distance.
const ABYSS_METERS: f32 = 450.0;
const SURF: Rgb = [0.72, 0.93, 0.9];
const SAND: Rgb = [0.9, 0.84, 0.64];
const GRASS: Rgb = [0.42, 0.6, 0.25];
const FOREST: Rgb = [0.25, 0.42, 0.17];
const ROCK: Rgb = [0.55, 0.53, 0.49];
/// Land this close to the sea is beach.
const BEACH_HEIGHT: f32 = 1.2;
/// Grass turns to dense forest by this height.
const FOREST_HEIGHT: f32 = 18.0;

fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    let t = t.clamp(0.0, 1.0);
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

fn water(depth: f32) -> Rgb {
    let t = (depth / OPEN_SEA_DEPTH).clamp(0.0, 1.0);
    let color = if t < 0.3 { mix(SHALLOW_WATER, MID_WATER, t / 0.3) } else { mix(MID_WATER, DEEP_WATER, (t - 0.3) / 0.7) };
    // A band of surf where the sea meets the beach.
    mix(SURF, color, depth / 0.8)
}

/// The open ocean, `meters` from the nearest drop-off: lighter near islands, with slow
/// swells so it doesn't read as an empty background. `swell` is -1 to 1.
fn open_sea(meters: f32, swell: f32) -> Rgb {
    let t = (meters / ABYSS_METERS).clamp(0.0, 1.0);
    let t = t * t * (3.0 - 2.0 * t);
    mix(DEEP_WATER, ABYSS, t).map(|v| v * (1.0 + swell * 0.09 * t))
}

/// Distance in cells from each cell to the nearest `true` one (8-way chamfer, rows of `side`).
fn distance_to(mask: &[bool], side: usize) -> Vec<f32> {
    const FAR: f32 = f32::MAX / 2.0;
    // A border of far cells all around, so every cell has all its neighbors.
    let width = side + 2;
    let mut d = vec![FAR; width * width];
    for (cells, mask) in d[width..].chunks_exact_mut(width).zip(mask.chunks_exact(side)) {
        for (cell, &m) in cells[1..].iter_mut().zip(mask) {
            *cell = if m { 0.0 } else { FAR };
        }
    }
    // From the row before: a pass of its own, as no cell in it waits for the one beside it.
    let from_row = |row: &mut [f32], before: &[f32]| {
        for (cell, b) in row[1..=side].iter_mut().zip(before.windows(3)) {
            *cell = cell.min(b[1] + 1.0).min(b[0].min(b[2]) + std::f32::consts::SQRT_2);
        }
    };
    for r in 1..=side {
        let (before, rows) = d.split_at_mut(r * width);
        let row = &mut rows[..width];
        from_row(row, &before[(r - 1) * width..]);
        for c in 1..=side {
            row[c] = row[c].min(row[c - 1] + 1.0);
        }
    }
    for r in (1..=side).rev() {
        let (rows, after) = d.split_at_mut((r + 1) * width);
        let row = &mut rows[r * width..];
        from_row(row, &after[..width]);
        for c in (1..=side).rev() {
            row[c] = row[c].min(row[c + 1] + 1.0);
        }
    }
    d[width..].chunks_exact(width).take(side).flat_map(|row| &row[1..=side]).copied().collect()
}

/// Smooth noise from -1 to 1 with features about `period` cells across.
fn swell(c: f32, r: f32, period: f32) -> f32 {
    let lattice = |x: i32, y: i32| -> f32 {
        let mut h = (x as u32).wrapping_mul(0x9E37_79B1) ^ (y as u32).wrapping_mul(0x85EB_CA77);
        h ^= h >> 15;
        h = h.wrapping_mul(0x2C1B_3C6D);
        h ^= h >> 12;
        (h & 0xFFFF) as f32 / 32767.5 - 1.0
    };
    let (x, y) = (c / period, r / period);
    let (x0, y0) = (x.floor(), y.floor());
    let ease = |t: f32| t * t * (3.0 - 2.0 * t);
    let (fx, fy) = (ease(x - x0), ease(y - y0));
    let (x0, y0) = (x0 as i32, y0 as i32);
    let top = lattice(x0, y0) * (1.0 - fx) + lattice(x0 + 1, y0) * fx;
    let bottom = lattice(x0, y0 + 1) * (1.0 - fx) + lattice(x0 + 1, y0 + 1) * fx;
    top * (1.0 - fy) + bottom * fy
}

/// A point of the open ocean: how many meters it is from a drop-off, and its swell.
type Sea = (f32, f32);

/// The open ocean's shading, on a `SEA_SIDE`-square grid coarser than the picture: how far
/// each point is from an island's drop-off, and its swells.
fn open_seas(zones: &[ZoneTerrain]) -> Vec<Sea> {
    let cell = MAP_SIDE / SEA_SIDE as f32;
    let mut shelf = vec![false; SEA_SIDE * SEA_SIDE];
    rasterize(&mut shelf, SEA_SIDE, zones, |cell, _, height| *cell = height > SEA_LEVEL - OPEN_SEA_DEPTH);
    let mut seas: Vec<Sea> = distance_to(&shelf, SEA_SIDE).into_iter().map(|d| ((d * cell).min(ABYSS_METERS * 2.0), 0.0)).collect();
    fill_rows(&mut seas, SEA_SIDE, |row, seas| {
        let r = row as f32 * cell;
        for (c, sea) in seas.iter_mut().enumerate() {
            let c = c as f32 * cell;
            sea.1 = swell(c, r, 260.0) * 0.65 + swell(c + 1000.0, r, 90.0) * 0.35;
        }
    });
    seas
}

/// The cell of the open ocean's grid before a pixel of the picture's row or column, and how
/// far the pixel is from it to the next.
fn sea_cell(pixel: usize) -> (usize, f32) {
    let at = ((pixel as f32 + 0.5) / (IMAGE_SIDE / SEA_SIDE) as f32 - 0.5).clamp(0.0, (SEA_SIDE - 1) as f32);
    let cell = (at as usize).min(SEA_SIDE - 2);
    (cell, at - cell as f32)
}

/// The ground's height over the whole map for the 3D map, `HEIGHT_SIDE` cells per side
/// with row 0 in the north (see `Terrain::heights`).
pub fn heights(zones: &[ZoneTerrain]) -> Vec<f32> {
    let cell = MAP_SIDE / HEIGHT_SIDE as f32;
    let mut heights = vec![f32::NAN; HEIGHT_SIDE * HEIGHT_SIDE];
    fill_rows(&mut heights, HEIGHT_SIDE, |row_from_north, cells| {
        let row = HEIGHT_SIDE - 1 - row_from_north;
        rasterize_row(cells, row, zones, |cell, _, height| *cell = height);
        let z = MAP_MIN + (row as f32 + 0.5) * cell;
        let near: Vec<&ZoneTerrain> = zones.iter().filter(|t| z > t.origin_z - FLOOR_FALL && z < t.origin_z + t.size_z + FLOOR_FALL).collect();
        for (c, height) in cells.iter_mut().enumerate().filter(|(_, h)| h.is_nan()) {
            let x = MAP_MIN + (c as f32 + 0.5) * cell;
            let edge = near.iter().filter_map(|t| t.nearest(x, z)).min_by(|a, b| a.0.total_cmp(&b.0));
            *height = match edge {
                Some((distance, edge)) if distance < FLOOR_FALL => {
                    let t = 1.0 - distance / FLOOR_FALL;
                    NO_FLOOR + (edge - NO_FLOOR) * t * t * (3.0 - 2.0 * t)
                }
                _ => NO_FLOOR,
            };
        }
    });
    heights
}

fn land(height: f32, slope: f32, rocky: bool) -> Rgb {
    let green = if rocky { ROCK } else { mix(GRASS, FOREST, (height - BEACH_HEIGHT) / FOREST_HEIGHT) };
    let inland = mix(SAND, green, (height - BEACH_HEIGHT) / 1.5);
    // Cliffs are bare whatever the island.
    mix(inland, ROCK, (slope - 0.9) / 0.6)
}

/// Draws the world, `IMAGE_SIDE` pixels per side with row 0 in the north, and its biomes.
pub fn draw(zones: &[ZoneTerrain]) -> Terrain {
    let meters = MAP_SIDE / IMAGE_SIDE as f32;
    let mut biomes = vec![DEEP_SEA; BIOME_SIDE * BIOME_SIDE];
    rasterize(&mut biomes, BIOME_SIDE, zones, |cell, _, height| *cell = biome_of(height, true));

    let seas = open_seas(zones);
    let sea_columns: Vec<(usize, f32)> = (0..IMAGE_SIDE).map(sea_cell).collect();
    let per_meter = 1.0 / (2.0 * SLOPE_REACH as f32 * meters);
    let mut image = vec![0u8; IMAGE_SIDE * IMAGE_SIDE * 3];
    fill_rows(&mut image, IMAGE_SIDE * 3, |row_from_north, pixels| {
        let row = IMAGE_SIDE - 1 - row_from_north;
        let (sea_row, down) = sea_cell(row);
        let (top, bottom) = (&seas[sea_row * SEA_SIDE..][..SEA_SIDE], &seas[(sea_row + 1) * SEA_SIDE..][..SEA_SIDE]);
        // The height of each pixel, whether it's on a rocky island, and the heights of the
        // rows its slope is taken from. Made row by row: for the whole picture at once they
        // would take more memory than the picture.
        let mut ground = vec![(NO_FLOOR, false); IMAGE_SIDE];
        rasterize_row(&mut ground, row, zones, |cell, zone, height| *cell = (height, zone.rocky));
        let heights_of = |row: usize| {
            let mut heights = vec![NO_FLOOR; IMAGE_SIDE];
            rasterize_row(&mut heights, row, zones, |cell, _, height| *cell = height);
            heights
        };
        let (south, north) = (heights_of(row.saturating_sub(SLOPE_REACH)), heights_of((row + SLOPE_REACH).min(IMAGE_SIDE - 1)));
        for (c, pixel) in pixels.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            let (h, rocky) = ground[c];
            let color = if SEA_LEVEL - h >= OPEN_SEA_DEPTH {
                let (col, across) = sea_columns[c];
                let between = |of: fn(&Sea) -> f32| {
                    let along = |row: &[Sea]| of(&row[col]) * (1.0 - across) + of(&row[col + 1]) * across;
                    along(top) * (1.0 - down) + along(bottom) * down
                };
                open_sea(between(|s| s.0), between(|s| s.1))
            } else {
                // Gradient in meters per meter, for light from the north-west.
                let dx = (ground[(c + SLOPE_REACH).min(IMAGE_SIDE - 1)].0 - ground[c.saturating_sub(SLOPE_REACH)].0) * per_meter;
                let dz = (north[c] - south[c]) * per_meter;
                let light = (1.0 + (-dx + dz) * 0.35).clamp(0.7, 1.25);
                if h > SEA_LEVEL {
                    let slope = (dx * dx + dz * dz).sqrt();
                    land(h - SEA_LEVEL, slope, rocky).map(|v| v * light)
                } else {
                    // The sea floor shows through shallow water only.
                    let depth = SEA_LEVEL - h;
                    let relief = 1.0 + (light - 1.0) * (1.0 - depth / 25.0).clamp(0.0, 1.0);
                    water(depth).map(|v| v * relief)
                }
            };
            for (byte, v) in pixel.iter_mut().zip(color) {
                *byte = (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            }
        }
    });
    Terrain { image, biomes, heights: heights(zones) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 100 m square terrain at `(x, z)`, all at `height` meters.
    fn flat(x: f32, z: f32, height: f32) -> ZoneTerrain {
        ZoneTerrain { origin_x: x, origin_z: z, size_x: 100.0, size_z: 100.0, base_y: -100.0, scale_y: 150.0, resolution: 3, heights: vec![(height + 100.0) / 150.0; 9], rocky: false }
    }

    #[test]
    fn heights_come_from_the_samples() {
        let mut zone = flat(0.0, 0.0, 0.0);
        // One corner raised: the far corner (row 2, column 2).
        zone.heights[8] = 1.0;
        let height_at = |x: f32, z: f32| zone.heights_along(z).and_then(|along| along(x));
        assert_eq!(height_at(0.0, 0.0), Some(0.0));
        assert_eq!(height_at(100.0, 100.0), Some(50.0));
        assert_eq!(height_at(75.0, 75.0), Some(12.5));
        assert_eq!(height_at(-1.0, 0.0), None);
        assert_eq!(height_at(0.0, 101.0), None);
    }

    #[test]
    fn measures_distance_to_the_nearest_cell() {
        let mut mask = vec![false; 25];
        mask[12] = true;
        let d = distance_to(&mask, 5);
        assert_eq!(d[12], 0.0);
        assert_eq!(d[13], 1.0);
        assert_eq!(d[14], 2.0);
        assert!((d[0] - 2.0 * std::f32::consts::SQRT_2).abs() < 1e-5);
    }

    #[test]
    fn distances_are_the_shortest_way_by_eight_neighbors() {
        let side = 23;
        let mut mask = vec![false; side * side];
        for i in [0, 47, 300, 528] {
            mask[i] = true;
        }
        for (i, d) in distance_to(&mask, side).into_iter().enumerate() {
            let shortest = mask.iter().enumerate().filter(|(_, &m)| m).map(|(j, _)| {
                let (dr, dc) = ((i / side).abs_diff(j / side), (i % side).abs_diff(j % side));
                let diagonal = dr.min(dc) as f32;
                diagonal * std::f32::consts::SQRT_2 + dr.max(dc) as f32 - diagonal
            });
            assert!((d - shortest.fold(f32::MAX, f32::min)).abs() < 1e-3, "cell {i}: {d}");
        }
        assert!(distance_to(&[false; 9], 3).iter().all(|&d| d > 1e30), "nothing to be near");
    }

    #[test]
    fn biomes_go_by_depth() {
        assert_eq!(biome_of(3.0, true), LAND);
        assert_eq!(biome_of(-2.0, true), SHALLOWS);
        assert_eq!(biome_of(-30.0, true), OPEN_SEA);
        assert_eq!(biome_of(-30.0, false), DEEP_SEA);
        assert_eq!(biome_of(-90.0, true), DEEP_SEA);
    }

    /// `cargo test --release -p game-maps-agent -- --ignored --nocapture times_a_stranded_deep_world`
    /// The checksum says whether the picture is still the same.
    #[test]
    #[ignore = "a benchmark"]
    fn times_a_stranded_deep_world() {
        // As many zones as the game has, each an island with hills rising from the drop-off.
        let zones: Vec<ZoneTerrain> = (0..49)
            .map(|i| {
                let hill = |c: usize, r: usize| {
                    let (x, z) = (c as f32 / 128.0 - 1.0, r as f32 / 128.0 - 1.0);
                    let bumps = (x * 9.0 + i as f32).sin() * (z * 7.0).cos() * 0.06;
                    (0.8 - (x * x + z * z) * 0.8 + bumps).clamp(0.0, 1.0)
                };
                ZoneTerrain {
                    origin_x: -2300.0 + (i % 7) as f32 * 700.3,
                    origin_z: -2300.0 + (i / 7) as f32 * 700.3,
                    size_x: 250.0,
                    size_z: 250.0,
                    base_y: -100.0,
                    scale_y: 150.0,
                    resolution: 257,
                    heights: (0..257 * 257).map(|s| hill(s % 257, s / 257)).collect(),
                    rocky: i % 5 == 0,
                }
            })
            .collect();
        for _ in 0..5 {
            let started = std::time::Instant::now();
            let terrain = draw(&zones);
            let took = started.elapsed();
            println!("drawn in {:.0} ms, checksum {:x}", took.as_secs_f64() * 1000.0, crate::rows::checksum(&terrain));
        }
    }

    #[test]
    fn draws_islands_north_up() {
        // An island in the north-east corner of the map, the rest open sea.
        let island = flat(MAP_MIN + MAP_SIDE - 100.0, MAP_MIN + MAP_SIDE - 100.0, 10.0);
        let terrain = draw(&[island]);
        let pixel = |x: usize, y: usize| &terrain.image[(y * IMAGE_SIDE + x) * 3..][..3];
        let ne = pixel(IMAGE_SIDE - 5, 5);
        assert!(ne[1] > ne[2], "the north-east is land: {ne:?}");
        let sw = pixel(5, IMAGE_SIDE - 5);
        assert!(sw[2] > sw[0], "the south-west is sea: {sw:?}");
        // The sea darkens away from the island.
        let near = pixel(IMAGE_SIDE - 300, 300);
        assert!(near[2] > sw[2] + 30, "near the island the sea is lighter: {near:?} against {sw:?}");
        // Biomes run from the south, heights from the north.
        assert_eq!(terrain.biomes[0], DEEP_SEA);
        assert_eq!(terrain.biomes[terrain.biomes.len() - 1], LAND);
        assert!((terrain.heights[HEIGHT_SIDE - 1] - 10.0).abs() < 1e-3);
        assert_eq!(terrain.heights[HEIGHT_SIDE * (HEIGHT_SIDE - 1)], NO_FLOOR);
    }

    #[test]
    fn past_a_zone_the_floor_falls_away_to_the_open_ocean() {
        // A zone around the middle of the map, its floor 20 m under the sea.
        let heights = heights(&[flat(-50.0, -50.0, -20.0)]);
        let cell = MAP_SIDE / HEIGHT_SIDE as f32;
        let north_of_middle = |meters: f32| heights[(HEIGHT_SIDE / 2 - 1 - (meters / cell) as usize) * HEIGHT_SIDE + HEIGHT_SIDE / 2];
        assert!([0.0, 49.0].iter().all(|&m| (north_of_middle(m) + 20.0).abs() < 1e-3), "the zone's own floor");
        let falling = [60.0, 100.0, 150.0, 200.0].map(north_of_middle);
        assert!(falling.windows(2).all(|w| w[0] > w[1]) && falling[0] > NO_FLOOR + 100.0, "{falling:?}");
        assert_eq!(north_of_middle(260.0), NO_FLOOR);
        assert_eq!(heights[0], NO_FLOOR);
    }
}
