//! Draws a Valheim world from the textures its own map is built from.
//!
//! `Minimap` keeps three square textures of the whole world, one pixel per
//! `m_pixelSize` meters, row 0 in the south: the biome colors, a mask (red: forest, blue:
//! Ashlands lava and sea) and the height. The game combines them in a
//! shader; this does the same job with a hillshade, so the land's shape can be read.

use crate::rows::fill_rows;
use crate::worldmap::Terrain;

/// An RGBA pixel, as `Texture2D.GetPixels32` returns it.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Color32 {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

/// `ZoneSystem.m_waterLevel`.
const SEA_LEVEL: f32 = 30.0;
/// Where the world ends, in meters from its center.
const WORLD_RADIUS: f32 = 10500.0;
/// Width of the fade at the world's edge, in meters.
const EDGE_FADE: f32 = 250.0;

const SHALLOW_SEA: [f32; 3] = [0.27, 0.50, 0.60];
const DEEP_SEA: [f32; 3] = [0.05, 0.17, 0.29];
const BEYOND_WORLD: [f32; 3] = [0.03, 0.09, 0.16];
const ASHLANDS_SEA: [f32; 3] = [0.35, 0.14, 0.11];
const LAVA: [f32; 3] = [0.90, 0.33, 0.10];
/// Biome color of the Mistlands (`Minimap.m_mistlandsColor`). It's nearly black, which
/// hides everything on it, so it's drawn as `MISTLANDS`.
const MISTLANDS_BIOME: (u8, u8, u8) = (51, 51, 51);
const MISTLANDS: [f32; 3] = [0.30, 0.29, 0.35];
/// Depth at which the sea reaches its darkest, in meters.
const FULL_DEPTH: f32 = 45.0;
/// Swamps sit around sea level: this far under it they still read as swamp, not as sea.
const SWAMP_DEPTH: f32 = 3.0;
/// Biome color of the swamp (`Minimap.m_swampColor`).
const SWAMP: (u8, u8, u8) = (163, 114, 88);
/// How far swamp at or under the sea counts as above it.
const SWAMP_SHORE: f32 = 0.5;
/// Height over which the coast fades from sea to land, in meters.
const COAST_BLEND: f32 = 1.0;
/// How many output pixels each texture pixel becomes.
pub const UPSCALE: usize = 4;
/// How much forest darkens the land.
const FOREST_SHADE: f32 = 0.38;
/// Exaggerates slopes in the hillshade.
const RELIEF: f32 = 2.2;
/// Where the sun stands, in the north-west, scaled so its light on flat ground is 1.
const SUN: [f32; 2] = [-0.5 / 0.7, 0.5 / 0.7];

fn mix(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

fn scale(c: [f32; 3], s: f32) -> [f32; 3] {
    [c[0] * s, c[1] * s, c[2] * s]
}

/// A 16-bit float (how `m_heightTexture` stores heights).
#[inline]
fn half_to_f32(h: u16) -> f32 {
    let sign = u32::from(h & 0x8000) << 16;
    let exp = u32::from((h >> 10) & 0x1f);
    let frac = u32::from(h & 0x3ff);
    match exp {
        0 => {
            if frac == 0 {
                f32::from_bits(sign)
            } else {
                let v = (frac as f32) * (1.0 / 16_777_216.0);
                if sign != 0 { -v } else { v }
            }
        }
        0x1f => 0.0, // infinity or not a number: never a height
        e => f32::from_bits(sign | ((e + 112) << 23) | (frac << 13)),
    }
}

/// Lights the land by how it slopes.
struct Slopes<'a> {
    height: &'a [f32],
    size: usize,
    /// [`RELIEF`] over the distance between two neighbors, for 1 and 2 pixels apart.
    per_meter: [f32; 2],
}

impl<'a> Slopes<'a> {
    fn new(height: &'a [f32], size: usize, pixel_meters: f32) -> Self {
        Self { height, size, per_meter: [RELIEF / pixel_meters, RELIEF / (2.0 * pixel_meters)] }
    }

    /// The light on the land at `(x, y)`: 1 on flat ground.
    fn light(&self, x: usize, y: usize) -> f32 {
        let last = self.size - 1;
        let at = |x: usize, y: usize| self.height[y * self.size + x];
        // At the map's edges there's a neighbor on one side only.
        let scale = |i: usize| self.per_meter[usize::from(i > 0 && i < last)];
        let nx = (at(x.saturating_sub(1), y) - at((x + 1).min(last), y)) * scale(x);
        let ny = (at(x, y.saturating_sub(1)) - at(x, (y + 1).min(last))) * scale(y);
        let light = (nx * SUN[0] + ny * SUN[1] + 1.0) / (nx * nx + ny * ny + 1.0).sqrt();
        (0.55 + 0.5 * light).clamp(0.45, 1.3)
    }
}

fn sea(height: f32, ash: f32) -> [f32; 3] {
    let depth = ((SEA_LEVEL - height) / FULL_DEPTH).clamp(0.0, 1.0);
    mix(mix(SHALLOW_SEA, DEEP_SEA, depth), ASHLANDS_SEA, 0.75 * ash)
}

/// The land's color on flat ground.
fn land(biome: Color32, mask: Color32, height: f32) -> [f32; 3] {
    let color = if (biome.r, biome.g, biome.b) == MISTLANDS_BIOME { MISTLANDS } else { [f32::from(biome.r) / 255.0, f32::from(biome.g) / 255.0, f32::from(biome.b) / 255.0] };
    let forest = f32::from(mask.r) / 255.0;
    let lava = f32::from(mask.b) / 255.0;
    let altitude = ((height - SEA_LEVEL) / 200.0).clamp(0.0, 1.0);
    let shaded = scale(color, (1.0 - FOREST_SHADE * forest) * (0.92 + 0.16 * altitude));
    mix(shaded, LAVA, 0.5 * lava)
}

/// Biome ids in `biomes.bin`, matching `games/valheim/game.json`.
const OCEAN: u8 = 0;
const MEADOWS: u8 = 1;
const BLACK_FOREST: u8 = 2;
const SWAMP_ID: u8 = 3;
const MOUNTAIN: u8 = 4;
const PLAINS: u8 = 5;
const MISTLANDS_ID: u8 = 6;
const ASHLANDS: u8 = 7;
const DEEP_NORTH: u8 = 8;

/// `WorldGenerator.IsDeepnorth`.
fn in_deep_north(x: f32, z: f32) -> bool {
    const RADIUS: f64 = 12000.0;
    const WOBBLE: f64 = 100.0;
    let (x, z) = (f64::from(x), f64::from(z));
    let distance_sq = x * x + (z + 4000.0) * (z + 4000.0);
    // Its border wobbles, which only matters close to it.
    if distance_sq < (RADIUS - WOBBLE) * (RADIUS - WOBBLE) {
        return false;
    }
    if distance_sq > (RADIUS + WOBBLE) * (RADIUS + WOBBLE) {
        return true;
    }
    distance_sq.sqrt() > RADIUS + (x.atan2(z) * 20.0).sin() * WOBBLE
}

/// Which biome a pixel of the game's map is, from its biome color. Ocean, mountains and the
/// Deep North are all white in it, so height and position tell those apart.
fn biome_of(color: Color32, height: f32, x: f32, z: f32) -> u8 {
    match (color.r, color.g, color.b) {
        (146, 167, 92) => MEADOWS,
        (107, 116, 63) => BLACK_FOREST,
        (163, 114, 88) => SWAMP_ID,
        (231, 171, 120) => PLAINS,
        (51, 51, 51) => MISTLANDS_ID,
        (123, 32, 32) => ASHLANDS,
        _ if height < SEA_LEVEL => OCEAN,
        _ if in_deep_north(x, z) => DEEP_NORTH,
        _ => MOUNTAIN,
    }
}

/// The biome of every pixel, row 0 in the south.
fn biomes(size: usize, pixel_meters: f32, biome: &[Color32], height: &[f32]) -> Vec<u8> {
    let middle = size as f32 / 2.0;
    let at = |i: usize| (i as f32 + 0.5 - middle) * pixel_meters;
    let mut out = vec![OCEAN; size * size];
    fill_rows(&mut out, size, |y, row| {
        for (x, id) in row.iter_mut().enumerate() {
            let i = y * size + x;
            *id = biome_of(biome[i], height[i], at(x), at(y));
        }
    });
    out
}

/// One pixel of the source textures, drawn as both land and sea: at the coast, each side
/// blends only with its own kind, so the white of the ocean biome never shows.
#[derive(Clone, Copy, Default)]
struct Ground {
    /// Above 0 is land: meters above the sea, with shallow swamp counted as land.
    shore: f32,
    /// The land's color on flat ground, and the light on it in [`LIGHT_STEP`]s.
    land: [u8; 3],
    light: u8,
    sea: [u8; 3],
}

/// Holds the brightest slope (1.3) in a byte.
const LIGHT_STEP: f32 = 1.3 / 255.0;

fn to_bytes(c: [f32; 3]) -> [u8; 3] {
    c.map(|v| (v.clamp(0.0, 1.0) * 255.0) as u8)
}

fn ground(size: usize, pixel_meters: f32, biome: &[Color32], mask: &[Color32], height: &[f32]) -> Vec<Ground> {
    // Pixels well below sea level and swamp depth never contribute to land shading.
    const DEEP_SEA_CUTOFF: f32 = SEA_LEVEL - SWAMP_DEPTH - COAST_BLEND - 1.0;
    let slopes = Slopes::new(height, size, pixel_meters);
    let mut out = vec![Ground::default(); size * size];
    fill_rows(&mut out, size, |y, row| {
        for (x, ground) in row.iter_mut().enumerate() {
            let i = y * size + x;
            let (b, m, h) = (biome[i], mask[i], height[i]);
            let swamp = (b.r, b.g, b.b) == SWAMP && h > SEA_LEVEL - SWAMP_DEPTH;
            ground.shore = if swamp { (h - SEA_LEVEL).max(SWAMP_SHORE) } else { h - SEA_LEVEL };
            if h > DEEP_SEA_CUTOFF {
                ground.land = to_bytes(land(b, m, h));
                ground.light = (slopes.light(x, y) / LIGHT_STEP) as u8;
            }
            if ground.shore <= COAST_BLEND + 1.0 {
                ground.sea = to_bytes(sea(h, f32::from(m.b) / 255.0));
            }
        }
    });
    out
}

/// How much the four pixels around an output pixel count: first the one it's in, then its
/// neighbors across and along, then the diagonal one.
#[derive(Clone, Copy)]
struct Weights {
    /// By distance, for what changes gradually: height, light and water.
    soft: [f32; 4],
    /// Mostly the nearest, for what one pixel is and the next isn't: biome and forest. Their
    /// borders come out as clean lines, rounded at the corners, instead of a wide blur.
    crisp: [f32; 4],
}

impl Weights {
    /// For an output pixel `across` and `along` from the middle of the pixel it's in.
    fn new(across: f32, along: f32) -> Self {
        let soft = [(1.0 - across) * (1.0 - along), across * (1.0 - along), (1.0 - across) * along, across * along];
        let sharpened = soft.map(|w| w * w * w);
        let sum: f32 = sharpened.iter().sum();
        Self { soft, crisp: sharpened.map(|w| w / sum) }
    }
}

/// The color between four pixels, some of which may be land and some sea.
fn blend(corners: [&Ground; 4], weights: &Weights) -> [f32; 3] {
    let (mut shore, mut light) = (0.0, 0.0);
    let (mut crisp_land, mut soft_land, mut soft_sea) = (0.0, 0.0, 0.0);
    let (mut land_color, mut sea_color) = ([0.0f32; 3], [0.0f32; 3]);
    let add = |sum: &mut [f32; 3], color: [u8; 3], w: f32| (0..3).for_each(|i| sum[i] += f32::from(color[i]) * w);
    for ((g, soft), crisp) in corners.into_iter().zip(weights.soft).zip(weights.crisp) {
        shore += g.shore * soft;
        if g.shore > 0.0 {
            light += f32::from(g.light) * soft;
            soft_land += soft;
            crisp_land += crisp;
            add(&mut land_color, g.land, crisp);
        } else {
            soft_sea += soft;
            add(&mut sea_color, g.sea, soft);
        }
    }
    // All four of one kind have the height of it too, so the other is never asked for.
    let sea = if soft_sea > 0.0 { scale(sea_color, 1.0 / (255.0 * soft_sea)) } else { [0.0; 3] };
    if soft_land == 0.0 {
        return sea;
    }
    let land = scale(land_color, light * LIGHT_STEP / (255.0 * crisp_land * soft_land));
    if soft_sea == 0.0 {
        return land;
    }
    mix(sea, land, (shore / COAST_BLEND + 0.5).clamp(0.0, 1.0))
}

/// The pixel an output pixel is in, and the next nearest (itself at the map's edge).
fn nearest_two(i: usize, size: usize) -> (usize, usize) {
    let near = i / UPSCALE;
    (near, if i % UPSCALE < UPSCALE / 2 { near.saturating_sub(1) } else { (near + 1).min(size - 1) })
}

/// How far an output pixel is from the middle of the one it's in, in texture pixels.
fn off_middle(i: usize) -> f32 {
    (((i % UPSCALE) as f32 + 0.5) / UPSCALE as f32 - 0.5).abs()
}

/// Draws the world as 8-bit RGB, `size * UPSCALE` pixels per side, row 0 in the north. The
/// textures hold `size * size` pixels each, row 0 in the south. Land and sea are told apart
/// between their pixels, so coasts come out smooth when the map is zoomed in.
pub fn draw(size: usize, pixel_meters: f32, biome: Vec<Color32>, mask: Vec<Color32>, height: Vec<u16>) -> Terrain {
    if size == 0 || [biome.len(), mask.len(), height.len()] != [size * size; 3] {
        return Terrain { image: Vec::new(), biomes: Vec::new(), heights: Vec::new() };
    }
    let (ground, biomes, heights) = {
        let mut meters = vec![0.0; size * size];
        fill_rows(&mut meters, size, |y, row| {
            for (m, &h) in row.iter_mut().zip(&height[y * size..]) {
                *m = half_to_f32(h);
            }
        });
        let (ground, biomes) = (ground(size, pixel_meters, &biome, &mask, &meters), biomes(size, pixel_meters, &biome, &meters));
        // The map's heights start in the north. Turned over where they are: this is the game's
        // memory.
        let (south, north) = meters.split_at_mut(size / 2 * size);
        for (a, b) in south.chunks_exact_mut(size).zip(north.chunks_exact_mut(size).rev()) {
            a.swap_with_slice(b);
        }
        (ground, biomes, meters)
    };
    // 40 MB in the game's process that the picture, at 200 MB, has no more use for.
    drop((biome, mask, height));
    let side = size * UPSCALE;
    let middle = side as f32 / 2.0;
    let meters = pixel_meters / UPSCALE as f32;
    let square = |meters_out: f32| (meters_out / meters) * (meters_out / meters);
    let (inner_sq, outer_sq) = (square(WORLD_RADIUS), square(WORLD_RADIUS + EDGE_FADE));
    let beyond_world = to_bytes(BEYOND_WORLD);
    let weights: [[Weights; UPSCALE]; UPSCALE] = std::array::from_fn(|y| std::array::from_fn(|x| Weights::new(off_middle(x), off_middle(y))));
    let mut image = vec![0u8; side * side * 3];
    fill_rows(&mut image, side * 3, |row, pixels| {
        let y = side - 1 - row;
        let (near_y, far_y) = nearest_two(y, size);
        let (near_row, far_row) = (&ground[near_y * size..][..size], &ground[far_y * size..][..size]);
        let dy = y as f32 + 0.5 - middle;
        for (x, pixel) in pixels.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            let dx = x as f32 + 0.5 - middle;
            let distance_sq = dx * dx + dy * dy;
            if distance_sq >= outer_sq {
                pixel.copy_from_slice(&beyond_world);
                continue;
            }
            let (near_x, far_x) = nearest_two(x, size);
            let corners = [&near_row[near_x], &near_row[far_x], &far_row[near_x], &far_row[far_x]];
            let mut color = blend(corners, &weights[y % UPSCALE][x % UPSCALE]);
            if distance_sq > inner_sq {
                let beyond = ((distance_sq.sqrt() * meters - WORLD_RADIUS) / EDGE_FADE).clamp(0.0, 1.0);
                color = mix(color, BEYOND_WORLD, beyond);
            }
            pixel.copy_from_slice(&to_bytes(color));
        }
    });
    Terrain { image, biomes, heights }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_half_floats() {
        assert_eq!(half_to_f32(0x0000), 0.0);
        assert_eq!(half_to_f32(0x3c00), 1.0);
        assert_eq!(half_to_f32(0xc000), -2.0);
        assert_eq!(half_to_f32(0x4f80), 30.0);
        assert_eq!(half_to_f32(0x7c00), 0.0);
    }

    #[test]
    fn biomes_meet_in_a_line_and_light_in_a_gradient() {
        let ground = |land: [u8; 3], light: u8| Ground { shore: 20.0, land, light, sea: [0; 3] };
        let flat = (1.0 / LIGHT_STEP) as u8;
        let (grass, rock) = (ground([0, 200, 0], flat), ground([200, 0, 0], flat));
        // Beside the border and one output pixel further from it.
        let share = |across: f32| blend([&grass, &rock, &grass, &rock], &Weights::new(across, 0.1))[0] * 255.0 / 200.0;
        assert!(share(0.375) < 0.2 && share(0.125) < 0.01, "{} {}", share(0.375), share(0.125));
        let shade = ground([0, 200, 0], flat / 2);
        let lit = |across: f32| blend([&grass, &shade, &grass, &shade], &Weights::new(across, 0.1))[1] * 255.0 / 200.0;
        assert!((lit(0.375) - 0.81).abs() < 0.02 && (lit(0.125) - 0.93).abs() < 0.02, "{} {}", lit(0.375), lit(0.125));
    }

    #[test]
    fn the_deep_north_wobbles_only_at_its_border() {
        let game = |x: f64, z: f64| x.hypot(z + 4000.0) > 12000.0 + (x.atan2(z) * 20.0).sin() * 100.0;
        for x in (-10500..=10500).step_by(97) {
            for z in (5000..=10500).step_by(13) {
                assert_eq!(in_deep_north(x as f32, z as f32), game(f64::from(x), f64::from(z)), "{x} {z}");
            }
        }
    }

    #[test]
    fn textures_that_dont_fit_draw_nothing() {
        let (biome, mask, height) = world(4, 0x5640);
        assert!(draw(0, 12.0, vec![], vec![], vec![]).image.is_empty());
        assert!(draw(4, 12.0, biome.clone(), mask[1..].to_vec(), height.clone()).image.is_empty());
        assert!(draw(5, 12.0, biome, mask, height).biomes.is_empty());
    }

    /// 0x4f80 is sea level, 0x5640 is 100 m.
    fn world(size: usize, height: u16) -> (Vec<Color32>, Vec<Color32>, Vec<u16>) {
        (vec![Color32 { r: 146, g: 167, b: 92, a: 255 }; size * size], vec![Color32::default(); size * size], vec![height; size * size])
    }

    /// `cargo test --release -p game-maps-agent -- --ignored --nocapture times_a_valheim_world`
    /// The checksum says whether the picture is still the same.
    #[test]
    #[ignore = "a benchmark"]
    fn times_a_valheim_world() {
        // The game's size, with land and sea, biomes and forest in patches of its own scale.
        let size = 2048;
        let biomes = [[146, 167, 92], [107, 116, 63], [163, 114, 88], [231, 171, 120], [51, 51, 51]];
        let (mut biome, mut mask, mut height) = world(size, 0);
        for i in 0..size * size {
            let (x, y) = ((i % size) as f32, (i / size) as f32);
            let meters = 30.0 + 40.0 * ((x * 0.021).sin() + (y * 0.017).cos() + 0.3 * (x * 0.13 + y * 0.11).sin());
            height[i] = if meters < 0.01 { 0 } else { ((meters.to_bits() >> 13) - (112 << 10)) as u16 };
            let [r, g, b] = biomes[(i % size / 90 + i / size / 70) % biomes.len()];
            biome[i] = if meters < SEA_LEVEL { Color32 { r: 255, g: 255, b: 255, a: 255 } } else { Color32 { r, g, b, a: 255 } };
            mask[i].r = if (x * 0.07).sin() * (y * 0.09).sin() > 0.2 { 255 } else { 0 };
        }
        for _ in 0..5 {
            let (biome, mask, height) = (biome.clone(), mask.clone(), height.clone());
            let started = std::time::Instant::now();
            let terrain = draw(size, 12.0, biome, mask, height);
            let took = started.elapsed();
            println!("drawn in {:.0} ms, checksum {:x}", took.as_secs_f64() * 1000.0, crate::rows::checksum(&terrain));
        }
    }

    #[test]
    fn flips_rows_so_north_comes_first() {
        let size = 4;
        let (biome, mask, mut height) = world(size, 0x5640);
        // The south row is under water.
        height[..size].fill(0);
        let terrain = draw(size, 12.0, biome, mask, height);
        let side = size * UPSCALE;
        let pixel = |x: usize, y: usize| &terrain.image[(y * side + x) * 3..][..3];
        assert!(pixel(0, side - 1)[2] > pixel(0, side - 1)[0], "the south is blue");
        assert!(pixel(0, 0)[1] > pixel(0, 0)[2], "the north is green");
        assert_eq!(terrain.heights.len(), size * size);
        assert_eq!((terrain.heights[size * (size - 1)], terrain.heights[0]), (0.0, 100.0), "the heights too");
    }

    #[test]
    fn tells_the_white_biomes_apart() {
        let white = Color32 { r: 255, g: 255, b: 255, a: 255 };
        assert_eq!(biome_of(white, 10.0, 0.0, 0.0), OCEAN);
        assert_eq!(biome_of(white, 200.0, 0.0, 0.0), MOUNTAIN);
        assert_eq!(biome_of(white, 60.0, 0.0, 9500.0), DEEP_NORTH);
        assert_eq!(biome_of(Color32 { r: 146, g: 167, b: 92, a: 255 }, 40.0, 0.0, 0.0), MEADOWS);
    }

    #[test]
    fn the_ocean_biome_never_shows_at_the_coast() {
        let size = 4;
        // White ocean biome on the left under water, meadows on the right above it.
        let mut biome = vec![Color32 { r: 255, g: 255, b: 255, a: 255 }; size * size];
        let mut height = vec![0x4c00u16; size * size];
        for y in 0..size {
            for x in 2..size {
                biome[y * size + x] = Color32 { r: 146, g: 167, b: 92, a: 255 };
                height[y * size + x] = 0x5640;
            }
        }
        let image = draw(size, 12.0, biome, vec![Color32::default(); size * size], height).image;
        assert!(image.iter().step_by(3).all(|&red| red < 235), "no white pixels");
    }

    #[test]
    fn past_the_world_edge_is_empty_sea() {
        let size = 2048;
        let (biome, mask, height) = world(size, 0x5640);
        let image = draw(size, 12.0, biome, mask, height).image;
        let expected: Vec<u8> = BEYOND_WORLD.iter().map(|c| (c * 255.0) as u8).collect();
        assert_eq!(&image[..3], expected.as_slice());
    }

    #[test]
    fn swamp_just_under_the_sea_stays_swamp() {
        let size = 2;
        let (mut biome, mask, _) = world(size, 0);
        biome.fill(Color32 { r: SWAMP.0, g: SWAMP.1, b: SWAMP.2, a: 255 });
        // 29 m: one meter under the sea.
        let image = draw(size, 12.0, biome, mask, vec![0x4f40; size * size]).image;
        assert!(image[0] > image[2], "red over blue: {:?}", &image[..3]);
    }
}
