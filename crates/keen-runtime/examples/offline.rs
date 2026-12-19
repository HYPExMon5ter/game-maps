//! Runs the runtime's lookups on a copy of a game's executable image, outside the game, to
//! see what a game update broke without playing it.
//!
//! The copy is the image as mapped in the running game (its code decrypted), dumped with
//! `ReadProcessMemory` from its base to `SizeOfImage`. It's mapped back at that same base,
//! as the code's absolute addresses need. Dump it before Game Maps attaches: the agent's
//! hooks patch the entries of the systems it reads, and their queries don't decode after.
//!
//! ```sh
//! cargo run -p keen-runtime --example offline -- <image.bin> <base, hex> [system...]
//! ```

use std::ffi::c_void;

use keen_runtime::{Image, Keen};
use windows::Win32::System::Memory::{VirtualAlloc, MEM_COMMIT, MEM_RESERVE, PAGE_EXECUTE_READWRITE};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [path, base, systems @ ..] = &args[..] else {
        eprintln!("usage: offline <image.bin> <base, hex> [system...]");
        std::process::exit(2);
    };
    let bytes = std::fs::read(path).expect("read the image");
    let base = usize::from_str_radix(base.trim_start_matches("0x"), 16).expect("base in hex");
    let mapped = unsafe { VirtualAlloc(Some(base as *const c_void), bytes.len(), MEM_RESERVE | MEM_COMMIT, PAGE_EXECUTE_READWRITE) };
    assert_eq!(mapped as usize, base, "the image's base is taken in this process");
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), base as *mut u8, bytes.len()) };

    let keen = Keen::from_image(unsafe { Image::at(base) }).expect("reflection");
    println!("{} types, {} systems", keen.reflection.type_count(), keen.reflection.systems().len());
    let started = std::time::Instant::now();
    match keen.input_builder() {
        Ok(at) => println!("input builder: +{:#x} in {:?}", at - base, started.elapsed()),
        Err(e) => println!("{e}"),
    }
    match keen.daytime() {
        Ok(d) => println!("time of day: {d:?}"),
        Err(e) => println!("{e}"),
    }
    for system in systems {
        match keen.query(system) {
            Ok(q) => println!("{system}: {} columns", q.components.len()),
            Err(e) => println!("{system}: {e}"),
        }
    }
}
