//! Finding what the engine's code knows by the shape of its instructions, starting from a
//! reflected system's entry function. Nothing here is an address or a byte pattern of one
//! build: each finder decodes the function and looks for a short sequence of instruction
//! kinds, taking the displacement or the call target it needs.

use iced_x86::{Code, Decoder, DecoderOptions, FlowControl, Instruction, MemorySize, Mnemonic, OpKind, Register};

use crate::mem;

/// Most bytes decoded from one function.
const FUNCTION_BYTES: usize = 0x2000;

/// Each instruction at `addr`, up to `max` of them, stopping at the bytes there are.
fn instructions(addr: usize, max: usize) -> impl Iterator<Item = Instruction> {
    let mut len = FUNCTION_BYTES;
    // The end of a mapped section may be closer than that.
    while len > 0x40 && !mem::readable(addr, len) {
        len /= 2;
    }
    let bytes = mem::try_bytes(addr, len).unwrap_or_default();
    Decoder::with_ip(64, bytes, addr as u64, DecoderOptions::NONE).into_iter().take(max).take_while(|ins| !ins.is_invalid())
}

/// The instructions at `addr`, up to `max` of them, stopping at the bytes there are.
pub fn decode(addr: usize, max: usize) -> Vec<Instruction> {
    instructions(addr, max).collect()
}

/// Direct call targets among the instructions at `addr` (see [`decode`]), in order, without
/// repeats.
pub fn decode_calls(addr: usize, max: usize) -> Vec<usize> {
    distinct_calls(instructions(addr, max))
}

/// A memory operand `[base + disp]` without an index.
fn base_disp(ins: &Instruction, operand: u32) -> Option<(Register, i64)> {
    (ins.op_kind(operand) == OpKind::Memory && ins.memory_index() == Register::None).then(|| (ins.memory_base(), ins.memory_displacement64() as i64))
}

fn direct_call(ins: &Instruction) -> Option<usize> {
    (ins.flow_control() == FlowControl::Call && ins.op0_kind() == OpKind::NearBranch64).then(|| ins.near_branch64() as usize)
}

/// A query's iterator calls in a system: `mov r8d, size; lea rdx, [base + disp]; ...;
/// call init`, then the same size for `call next`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IteratorCalls {
    pub init: usize,
    pub next: usize,
    pub size: u32,
    /// Where the system keeps its iterator: base register and displacement.
    pub buffer: (Register, i64),
}

/// The iterator call at `code[i]`, if it is one: its target, size and buffer.
fn iterator_call(code: &[Instruction], i: usize) -> Option<(usize, u32, (Register, i64))> {
    let target = direct_call(&code[i])?;
    let before = &code[i.saturating_sub(4)..i];
    let size = before.iter().rev().find(|p| p.code() == Code::Mov_r32_imm32 && p.op0_register() == Register::R8D)?.immediate32();
    let buffer = before.iter().rev().find(|p| p.mnemonic() == Mnemonic::Lea && p.op0_register() == Register::RDX).and_then(|p| base_disp(p, 1))?;
    Some((target, size, buffer))
}

/// The first iterator call of a system that only reads resources, which has no rows to go
/// through and so no `next`: `init` and the iterator's buffer.
pub fn iterator_init(code: &[Instruction]) -> Option<(usize, (Register, i64))> {
    (0..code.len()).find_map(|i| iterator_call(code, i)).map(|(init, _, buffer)| (init, buffer))
}

/// Calls made on a word of the iterator: `mov rcx, [buffer + 8 * word]` a few instructions
/// before a direct call. Each call target with the word it's passed, in order.
pub fn calls_on_words(code: &[Instruction], buffer: (Register, i64)) -> Vec<(usize, usize)> {
    let word_of = |ins: &Instruction| {
        let (base, disp) = base_disp(ins, 1).filter(|_| ins.code() == Code::Mov_r64_rm64 && ins.op0_register() == Register::RCX)?;
        let offset = disp - buffer.1;
        (base == buffer.0 && offset >= 0 && offset % 8 == 0).then_some((offset / 8) as usize)
    };
    code.iter()
        .enumerate()
        .filter_map(|(i, ins)| {
            let target = direct_call(ins)?;
            let before = &code[i.saturating_sub(4)..i];
            // The nearest write of rcx before the call is the word.
            let last = before.iter().rev().find(|p| p.op0_kind() == OpKind::Register && matches!(p.op0_register(), Register::RCX | Register::ECX | Register::CL))?;
            Some((word_of(last)?, target))
        })
        .collect()
}

/// Where a function stores what a call returns and then compares it: `call ...;
/// mov [reg + disp], rax; cmp rax, [...]`. The displacement.
pub fn stored_and_compared(f: &[Instruction]) -> Option<usize> {
    f.windows(3).find_map(|w| {
        direct_call(&w[0])?;
        let (_, disp) = base_disp(&w[1], 0).filter(|_| w[1].code() == Code::Mov_rm64_r64 && w[1].op1_register() == Register::RAX)?;
        (w[2].mnemonic() == Mnemonic::Cmp && w[2].op0_register() == Register::RAX && w[2].op1_kind() == OpKind::Memory && disp > 0).then_some(disp as usize)
    })
}

pub fn iterator_calls(code: &[Instruction]) -> Option<IteratorCalls> {
    let mut found: Option<IteratorCalls> = None;
    for i in 0..code.len() {
        let Some((target, size, buffer)) = iterator_call(code, i) else { continue };
        match found {
            None => found = Some(IteratorCalls { init: target, next: 0, size, buffer }),
            Some(mut calls) if calls.size == size && calls.buffer == buffer && target != calls.init => {
                calls.next = target;
                return Some(calls);
            }
            _ => {}
        }
    }
    None
}

/// Where a query's descriptor (`*ctx`) keeps its rows, read from the iterator's `next`:
///
/// - `mov eax, [rcx + row]`: the context's current row;
/// - `cmp rax, [r8 + rows]`: how many rows there are;
/// - `movzx eax, byte [r8 + lookups]` with `lea rcx, [r8 + ...]`: components reached through
///   a pointer per row (the first group of iterator words);
/// - `movzx r?, word [r8 + columns]` and `movzx r?, word [r8 + columns + 2]`: how many
///   strided columns the query reads, then how many it writes (with change tracking);
/// - `lea r?, [r8 + records]`: a 16-byte record per column, read columns first: the
///   first row's address, then the stride (u16) and the component's type index (u16).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DescriptorLayout {
    pub ctx_row: usize,
    pub rows: usize,
    pub lookups: usize,
    pub columns: usize,
    pub written: usize,
    pub records: usize,
}

impl DescriptorLayout {
    /// The bytes from the descriptor's start that hold its counts.
    pub fn header_len(&self) -> usize {
        (self.rows + 8).max(self.lookups + 1).max(self.columns + 2).max(self.written + 2)
    }
}

pub fn descriptor_layout(next: &[Instruction]) -> Option<DescriptorLayout> {
    // r8 holds the descriptor: `mov r8, [rcx]`.
    let desc = next.iter().find(|i| i.code() == Code::Mov_r64_rm64 && base_disp(i, 1) == Some((Register::RCX, 0)))?.op0_register();
    let on_desc = |i: &Instruction| base_disp(i, 1).filter(|(b, _)| *b == desc).map(|(_, d)| d);
    let ctx_row = next.iter().find(|i| i.code() == Code::Mov_r32_rm32 && i.op0_register() == Register::EAX).and_then(|i| base_disp(i, 1)).filter(|(b, _)| *b == Register::RCX)?.1;
    let rows = next.iter().find(|i| i.mnemonic() == Mnemonic::Cmp && i.op0_register() == Register::RAX).and_then(on_desc)?;
    let lookups = next.iter().find(|i| i.mnemonic() == Mnemonic::Movzx && i.memory_size() == MemorySize::UInt8).and_then(on_desc)?;
    // The two counts sit side by side; the register is reused for other reads later on.
    let words: Vec<i64> = next.iter().filter(|i| i.mnemonic() == Mnemonic::Movzx && i.memory_size() == MemorySize::UInt16).filter_map(on_desc).collect();
    let pairs: Vec<i64> = words.iter().copied().filter(|&d| words.contains(&(d + 2))).collect();
    let [columns] = pairs[..] else { return None };
    let written = columns + 2;
    // The lookups' pointer arrays come first, then the column records.
    let mut leas = next.iter().filter(|i| i.mnemonic() == Mnemonic::Lea).filter_map(on_desc);
    let arrays = leas.next()?;
    let records = leas.find(|&d| d != arrays)?;
    let all = [ctx_row, rows, lookups, columns, written, records];
    all.iter().all(|&d| d > 0 && d < 0x10000).then_some(DescriptorLayout {
        ctx_row: ctx_row as usize,
        rows: rows as usize,
        lookups: lookups as usize,
        columns: columns as usize,
        written: written as usize,
        records: records as usize,
    })
}

/// What the iterator's `init` lays out after the columns: the words per written column,
/// from `lea r, [rax + rax*2]; shl r, 4` (written count times 48 bytes), and the query's
/// resources, `mov rax, [desc + array]; movzx ecx, byte [rax + count]`: a pointer array
/// with its count after it, copied whole into the words that follow the columns.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResourceLayout {
    pub written_words: usize,
    pub array: usize,
    pub count: usize,
}

pub fn resource_layout(init: &[Instruction]) -> Option<ResourceLayout> {
    // The compiler interleaves: look a few instructions on for the second of each pair.
    const GAP: usize = 4;
    let after = |i: usize| &init[i + 1..(i + 1 + GAP).min(init.len())];
    let written_bytes = init.iter().enumerate().find_map(|(i, lea)| {
        let tripled = lea.mnemonic() == Mnemonic::Lea && lea.memory_index_scale() == 2 && lea.memory_base() == lea.memory_index() && lea.memory_base() != Register::None && lea.memory_displacement64() == 0;
        if !tripled {
            return None;
        }
        after(i).iter().find(|shl| shl.mnemonic() == Mnemonic::Shl && shl.op0_register() == lea.op0_register() && shl.op1_kind() == OpKind::Immediate8).map(|shl| 3usize << shl.immediate8())
    })?;
    let (array, count) = init.iter().enumerate().find_map(|(i, load)| {
        let (_, array) = base_disp(load, 1).filter(|_| load.code() == Code::Mov_r64_rm64)?;
        let at = after(i).iter().find_map(|c| base_disp(c, 1).filter(|(b, _)| c.mnemonic() == Mnemonic::Movzx && c.memory_size() == MemorySize::UInt8 && *b == load.op0_register()))?.1;
        (array > 0 && at > 0).then_some((array as usize, at as usize))
    })?;
    (written_bytes % 8 == 0).then_some(ResourceLayout { written_words: written_bytes / 8, array, count })
}

/// The entity of the current row: `mov eax, [rcx + row]; ...; lea edx, [rax - 1];
/// mov rax, [rcx]; add rdx, rdx; mov rcx, [rax + records]; mov eax, [rcx + rdx*8]`:
/// 16-byte records whose first dword is the entity id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EntityRecords {
    pub offset: usize,
    pub stride: usize,
}

pub fn entity_records(f: &[Instruction]) -> Option<EntityRecords> {
    // A short function: up to the padding after it.
    let body = &f[..f.iter().position(|i| i.mnemonic() == Mnemonic::Int3).unwrap_or(f.len()).min(20)];
    let doubled = body.iter().any(|i| i.mnemonic() == Mnemonic::Add && i.op0_register() == Register::RDX && i.op1_register() == Register::RDX);
    let records = body.iter().find(|i| i.code() == Code::Mov_r64_rm64 && i.op0_register() == Register::RCX && base_disp(i, 1).is_some_and(|(b, d)| b == Register::RAX && d > 0))?;
    let read = body.iter().any(|i| i.code() == Code::Mov_r32_rm32 && i.memory_base() == Register::RCX && i.memory_index() == Register::RDX && i.memory_index_scale() == 8);
    (doubled && read).then(|| EntityRecords { offset: records.memory_displacement64() as usize, stride: 16 })
}

/// The local player check, `cmp [rdx + offset], ecx; sete al; ret`: the offset of the local
/// player's entity id in the resource the system passes it.
pub fn local_player_check(f: &[Instruction]) -> Option<usize> {
    match f {
        [cmp, sete, ret, ..] if cmp.mnemonic() == Mnemonic::Cmp && cmp.op1_register() == Register::ECX && sete.mnemonic() == Mnemonic::Sete && ret.flow_control() == FlowControl::Return => {
            base_disp(cmp, 0).filter(|(b, d)| *b == Register::RDX && *d >= 0 && *d < 0x100).map(|(_, d)| d as usize)
        }
        _ => None,
    }
}

/// Which iterator word a system passes the local player check: the call is preceded by
/// `mov rdx, reg`, and `reg` was loaded from the iterator, `mov reg, [base + disp]`.
pub fn local_check_word(code: &[Instruction], check: usize, buffer: (Register, i64)) -> Option<usize> {
    let call = code.iter().position(|i| direct_call(i) == Some(check))?;
    let window = &code[call.saturating_sub(24)..call];
    let source = window.iter().rev().find(|i| i.code() == Code::Mov_r64_rm64 && i.op0_register() == Register::RDX && i.op1_kind() == OpKind::Register)?.op1_register();
    let load = window.iter().rev().find(|i| i.code() == Code::Mov_r64_rm64 && i.op0_register() == source && i.op1_kind() == OpKind::Memory)?;
    let (base, disp) = base_disp(load, 1)?;
    word_of(base, disp, buffer, frame_delta(code))
}

/// How far `rbp` sits above `rsp` once a function's prologue has run (`lea rbp, [rsp + x]`
/// then `sub rsp, y`), so stack slots addressed either way compare.
pub fn frame_delta(code: &[Instruction]) -> Option<i64> {
    let lea = code.iter().position(|i| i.mnemonic() == Mnemonic::Lea && i.op0_register() == Register::RBP && i.memory_base() == Register::RSP)?;
    let x = code[lea].memory_displacement64() as i64;
    let sub = code[lea..].iter().take(8).find(|i| i.mnemonic() == Mnemonic::Sub && i.op0_register() == Register::RSP && matches!(i.op1_kind(), OpKind::Immediate32 | OpKind::Immediate8to64 | OpKind::Immediate32to64))?;
    Some(x + sub.immediate(1) as i64)
}

/// A stack slot as an offset from `rsp` after the prologue.
fn slot(base: Register, disp: i64, delta: Option<i64>) -> Option<i64> {
    match base {
        Register::RSP => Some(disp),
        Register::RBP => delta.map(|d| disp + d),
        _ => None,
    }
}

/// The iterator word a stack slot is, given where the iterator starts.
fn word_of(base: Register, disp: i64, buffer: (Register, i64), delta: Option<i64>) -> Option<usize> {
    let offset = if base == buffer.0 { disp - buffer.1 } else { slot(base, disp, delta)? - slot(buffer.0, buffer.1, delta)? };
    (offset > 0 && offset % 8 == 0).then_some((offset / 8) as usize)
}

/// Iterator words a system copies whole as a `keen::WorldTransform` (0x38 bytes: three
/// 16-byte moves and an 8-byte one from the same register): `mov r, [word]; ...;
/// movups x, [r]; movups x, [r + 10h]; movups x, [r + 20h]; movsd x, [r + 30h]`.
pub fn copied_transform_words(code: &[Instruction], buffer: (Register, i64)) -> Vec<usize> {
    let delta = frame_delta(code);
    let mut words = Vec::new();
    for (i, load) in code.iter().enumerate() {
        if load.code() != Code::Mov_r64_rm64 || load.op1_kind() != OpKind::Memory || load.memory_index() != Register::None {
            continue;
        }
        let r = load.op0_register();
        let reads: Vec<i64> = code[i + 1..(i + 24).min(code.len())]
            .iter()
            .filter(|m| m.op1_kind() == OpKind::Memory && m.memory_base() == r && m.memory_index() == Register::None && matches!(m.mnemonic(), Mnemonic::Movups | Mnemonic::Movsd | Mnemonic::Movdqu))
            .map(|m| m.memory_displacement64() as i64)
            .collect();
        if [0, 0x10, 0x20, 0x30].iter().all(|d| reads.contains(d)) {
            if let Some(w) = word_of(load.memory_base(), load.memory_displacement64() as i64, buffer, delta) {
                if !words.contains(&w) {
                    words.push(w);
                }
            }
        }
    }
    words
}

/// Where the function containing `at` starts: right after the `int3` padding before it.
pub fn function_start(text: &[u8], text_va: usize, at: usize) -> Option<usize> {
    let mut i = at.checked_sub(text_va)?;
    while i >= 2 {
        if text[i - 1] == 0xCC && text[i - 2] == 0xCC {
            return Some(text_va + i);
        }
        i -= 1;
    }
    None
}

/// Every `call rel32` in `text` (mapped at `text_va`) to each of `targets`: their call
/// sites, in one pass over the code.
pub fn call_sites(text: &[u8], text_va: usize, targets: &[usize]) -> Vec<Vec<usize>> {
    let mut out = vec![Vec::new(); targets.len()];
    for (i, call) in text.windows(5).enumerate() {
        if let [0xE8, a, b, c, d] = *call {
            let to = (text_va + i + 5) as i64 + i32::from_le_bytes([a, b, c, d]) as i64;
            for (sites, _) in out.iter_mut().zip(targets).filter(|(_, &target)| target as i64 == to) {
                sites.push(text_va + i);
            }
        }
    }
    out
}

/// Calls in `code` made with `mov dword [rsp + disp], value` among the few instructions
/// before them (a stack argument set right before the call): their targets.
pub fn calls_with_stack_argument(code: &[Instruction], disp: i64, value: u32) -> Vec<usize> {
    let mut out = Vec::new();
    for (i, set) in code.iter().enumerate() {
        let is_set = set.mnemonic() == Mnemonic::Mov
            && base_disp(set, 0) == Some((Register::RSP, disp))
            && matches!(set.op1_kind(), OpKind::Immediate32 | OpKind::Immediate8to32)
            && set.immediate32() == value;
        if !is_set {
            continue;
        }
        if let Some(t) = code[i + 1..(i + 9).min(code.len())].iter().find_map(direct_call) {
            if !out.contains(&t) {
                out.push(t);
            }
        }
    }
    out
}

/// A function that starts by saving its four register arguments to their home slots
/// (`mov [rsp+20h], r9; mov [rsp+18h], r8; mov [rsp+10h], rdx`): one that takes many.
pub fn saves_register_arguments(f: &[Instruction]) -> bool {
    let home = |i: &Instruction, disp: i64, reg: Register| i.mnemonic() == Mnemonic::Mov && base_disp(i, 0) == Some((Register::RSP, disp)) && i.op1_register() == reg;
    matches!(f, [a, b, c, ..] if home(a, 0x20, Register::R9) && home(b, 0x18, Register::R8) && home(c, 0x10, Register::RDX))
}

/// Direct call targets in `code`, in order, without repeats.
pub fn calls(code: &[Instruction]) -> Vec<usize> {
    distinct_calls(code.iter().copied())
}

fn distinct_calls(code: impl Iterator<Item = Instruction>) -> Vec<usize> {
    let mut out: Vec<usize> = Vec::new();
    for t in code.filter_map(|ins| direct_call(&ins)) {
        if !out.contains(&t) {
            out.push(t);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asm(bytes: &[u8], ip: u64) -> Vec<Instruction> {
        let mut d = Decoder::with_ip(64, bytes, ip, DecoderOptions::NONE);
        let mut out = Vec::new();
        while d.can_decode() {
            out.push(d.decode());
        }
        out
    }

    // From the game's `player_camera_transform` (client 26430625): the iterator calls.
    const SYSTEM: &[u8] = &[
        0x41, 0xB8, 0x50, 0x00, 0x00, 0x00, // mov r8d,50h
        0x48, 0x8D, 0x54, 0x24, 0x60, // lea rdx,[rsp+60h]
        0x48, 0x8B, 0xF9, // mov rdi,rcx
        0xE8, 0x00, 0x01, 0x00, 0x00, // call +0x100
        0x41, 0xB8, 0x50, 0x00, 0x00, 0x00, // mov r8d,50h
        0x48, 0x8D, 0x54, 0x24, 0x60, // lea rdx,[rsp+60h]
        0x48, 0x8B, 0xCF, // mov rcx,rdi
        0xE8, 0x00, 0x02, 0x00, 0x00, // call +0x200
        0x48, 0x8B, 0x5C, 0x24, 0x78, // mov rbx,[rsp+78h]
        0x48, 0x8D, 0x95, 0x68, 0x01, 0x00, 0x00, // lea rdx,[rbp+168h]
        0x48, 0x8B, 0xCF, // mov rcx,rdi
        0xE8, 0x00, 0x03, 0x00, 0x00, // call row_entity
        0x48, 0x8B, 0xD3, // mov rdx,rbx
        0x8B, 0x08, // mov ecx,[rax]
        0xE8, 0x00, 0x04, 0x00, 0x00, // call local check
    ];

    #[test]
    fn finds_the_iterator_calls_and_the_local_check_word() {
        let code = asm(SYSTEM, 0x1000);
        let calls = iterator_calls(&code).expect("found");
        assert_eq!(calls.size, 0x50);
        assert_eq!(calls.buffer, (Register::RSP, 0x60));
        assert_eq!(calls.init, 0x1000 + 19 + 0x100);
        assert_eq!(calls.next, 0x1000 + 38 + 0x200);
        let check = code.iter().rev().find_map(direct_call).unwrap();
        assert_eq!(local_check_word(&code, check, calls.buffer), Some(3));
    }

    #[test]
    fn reads_the_descriptor_layout_from_next() {
        let next = asm(
            &[
                0x57, // push rdi
                0x48, 0x83, 0xEC, 0x20, // sub rsp,20h
                0x4C, 0x8B, 0x01, // mov r8,[rcx]
                0x48, 0x8B, 0xFA, // mov rdi,rdx
                0x8B, 0x41, 0x08, // mov eax,[rcx+8]
                0x4C, 0x8B, 0xC9, // mov r9,rcx
                0x49, 0x3B, 0x80, 0x38, 0x08, 0x00, 0x00, // cmp rax,[r8+838h]
                0x41, 0x0F, 0xB6, 0x80, 0xB0, 0x04, 0x00, 0x00, // movzx eax,byte ptr [r8+4B0h]
                0x49, 0x8D, 0x88, 0x70, 0x04, 0x00, 0x00, // lea rcx,[r8+470h]
                0x41, 0x0F, 0xB7, 0x98, 0xBA, 0x04, 0x00, 0x00, // movzx ebx,word ptr [r8+4BAh]
                0x45, 0x0F, 0xB7, 0xA0, 0xB8, 0x04, 0x00, 0x00, // movzx r12d,word ptr [r8+4B8h]
                0x4D, 0x8D, 0xA8, 0xC8, 0x01, 0x00, 0x00, // lea r13,[r8+1C8h]
            ],
            0,
        );
        assert_eq!(descriptor_layout(&next), Some(DescriptorLayout { ctx_row: 8, rows: 0x838, lookups: 0x4b0, columns: 0x4b8, written: 0x4ba, records: 0x1c8 }));
    }

    #[test]
    fn finds_transforms_copied_from_the_iterator_across_frame_registers() {
        let code = asm(
            &[
                0x55, // push rbp
                0x57, // push rdi
                0x48, 0x8D, 0xAC, 0x24, 0xB8, 0xFE, 0xFF, 0xFF, // lea rbp,[rsp-148h]
                0x48, 0x81, 0xEC, 0x48, 0x02, 0x00, 0x00, // sub rsp,248h
                0x48, 0x8B, 0x45, 0x90, // mov rax,[rbp-70h]
                0x0F, 0x10, 0x00, // movups xmm0,[rax]
                0x0F, 0x10, 0x48, 0x10, // movups xmm1,[rax+10h]
                0x0F, 0x10, 0x40, 0x20, // movups xmm0,[rax+20h]
                0xF2, 0x0F, 0x10, 0x48, 0x30, // movsd xmm1,[rax+30h]
            ],
            0,
        );
        assert_eq!(frame_delta(&code), Some(0x100));
        // rbp-0x70 is rsp+0x90: word 6 of an iterator at rsp+0x60.
        assert_eq!(copied_transform_words(&code, (Register::RSP, 0x60)), vec![6]);
    }

    #[test]
    fn finds_calls_by_their_stack_argument_and_callers_by_their_call() {
        let code = asm(
            &[
                0xC7, 0x44, 0x24, 0x38, 0x01, 0x00, 0x00, 0x00, // mov dword ptr [rsp+38h],1
                0x48, 0x89, 0x44, 0x24, 0x30, // mov [rsp+30h],rax
                0xE8, 0x00, 0x01, 0x00, 0x00, // call +0x100
            ],
            0x1000,
        );
        assert_eq!(calls_with_stack_argument(&code, 0x38, 1), vec![0x1000 + 18 + 0x100]);
        assert!(calls_with_stack_argument(&code, 0x38, 0).is_empty());

        let text = [0xCC, 0xCC, 0x90, 0xE8, 0x10, 0x00, 0x00, 0x00, 0x90];
        assert_eq!(call_sites(&text, 0x2000, &[0x1, 0x2000 + 8 + 0x10]), vec![vec![], vec![0x2003]]);
        assert_eq!(function_start(&text, 0x2000, 0x2003), Some(0x2002));

        let prologue = asm(&[0x4C, 0x89, 0x4C, 0x24, 0x20, 0x4C, 0x89, 0x44, 0x24, 0x18, 0x48, 0x89, 0x54, 0x24, 0x10, 0x55], 0);
        assert!(saves_register_arguments(&prologue));
        assert!(!saves_register_arguments(&prologue[1..]));
    }

    #[test]
    fn reads_the_resource_layout_from_init() {
        let init = asm(
            &[
                0x4C, 0x8B, 0x09, // mov r9,[rcx]
                0x41, 0x0F, 0xB7, 0x81, 0xBA, 0x04, 0x00, 0x00, // movzx eax,word ptr [r9+4BAh]
                0x48, 0x8D, 0x34, 0x40, // lea rsi,[rax+rax*2]
                0x49, 0x8B, 0x81, 0xC0, 0x00, 0x00, 0x00, // mov rax,[r9+0C0h]
                0x48, 0xC1, 0xE6, 0x04, // shl rsi,4
                0x0F, 0xB6, 0x88, 0x00, 0x04, 0x00, 0x00, // movzx ecx,byte ptr [rax+400h]
            ],
            0,
        );
        // As the game has it: interleaved.
        assert_eq!(resource_layout(&init), Some(ResourceLayout { written_words: 6, array: 0xc0, count: 0x400 }));
        let init = asm(
            &[
                0x48, 0x8D, 0x34, 0x40, // lea rsi,[rax+rax*2]
                0x48, 0xC1, 0xE6, 0x04, // shl rsi,4
                0x49, 0x8B, 0x81, 0xC0, 0x00, 0x00, 0x00, // mov rax,[r9+0C0h]
                0x0F, 0xB6, 0x88, 0x00, 0x04, 0x00, 0x00, // movzx ecx,byte ptr [rax+400h]
            ],
            0,
        );
        assert_eq!(resource_layout(&init), Some(ResourceLayout { written_words: 6, array: 0xc0, count: 0x400 }));
    }

    #[test]
    fn reads_entity_records_and_the_local_check() {
        let row_entity = asm(
            &[
                0x8B, 0x41, 0x08, // mov eax,[rcx+8]
                0x4C, 0x8B, 0xC2, // mov r8,rdx
                0x85, 0xC0, // test eax,eax
                0x75, 0x06, // jne
                0x89, 0x02, // mov [rdx],eax
                0x48, 0x8B, 0xC2, // mov rax,rdx
                0xC3, // ret
                0x8D, 0x50, 0xFF, // lea edx,[rax-1]
                0x48, 0x8B, 0x01, // mov rax,[rcx]
                0x48, 0x03, 0xD2, // add rdx,rdx
                0x48, 0x8B, 0x88, 0x30, 0x08, 0x00, 0x00, // mov rcx,[rax+830h]
                0x8B, 0x04, 0xD1, // mov eax,[rcx+rdx*8]
                0xC3,
            ],
            0,
        );
        assert_eq!(entity_records(&row_entity), Some(EntityRecords { offset: 0x830, stride: 16 }));
        let check = asm(&[0x39, 0x4A, 0x04, 0x0F, 0x94, 0xC0, 0xC3], 0);
        assert_eq!(local_player_check(&check), Some(4));
    }

    // The game's `client_update_daytime` (client 1326332), whole, at its own offset.
    const DAYTIME: &[u8] = &[
        0x48, 0x89, 0x5C, 0x24, 0x08, 0x48, 0x89, 0x74, 0x24, 0x18, 0x57, 0x48, 0x83, 0xEC, 0x40, //
        0x41, 0xB8, 0x18, 0x00, 0x00, 0x00, // mov r8d,18h
        0x48, 0x8D, 0x54, 0x24, 0x20, // lea rdx,[rsp+20h]
        0x48, 0x8B, 0xF1, // mov rsi,rcx
        0xE8, 0xDE, 0x36, 0x6C, 0x00, // call init
        0x48, 0x8B, 0x4C, 0x24, 0x28, 0xE8, 0x84, 0x4D, 0xBA, 0x00, // mov rcx,[rsp+28h]; call (getter)
        0x48, 0x8B, 0x4C, 0x24, 0x28, 0x48, 0x8B, 0xF8, 0xE8, 0x47, 0xD5, 0xBA, 0x00, // mov rcx,[rsp+28h]; mov rdi,rax; call (getter)
        0x48, 0x8D, 0x54, 0x24, 0x58, 0x48, 0x8B, 0xCE, 0x48, 0x8B, 0xD8, 0xE8, 0xD7, 0x08, 0x6C, 0x00, // mov rcx,rsi: the context
        0x48, 0x8B, 0x4C, 0x24, 0x30, 0x4C, 0x8B, 0xC3, 0x48, 0x8B, 0xD7, 0x4C, 0x8B, 0x08, 0xE8, 0xC4, 0x80, 0xBD, 0x00, // mov rcx,[rsp+30h]; ...; call
        0x48, 0x8D, 0x54, 0x24, 0x58, 0x48, 0x8B, 0xCE, 0xE8, 0xB7, 0x08, 0x6C, 0x00, //
        0x48, 0x8B, 0x4C, 0x24, 0x30, 0x48, 0x8B, 0x10, 0xE8, 0x4A, 0x7D, 0xBD, 0x00, // mov rcx,[rsp+30h]; mov rdx,[rax]; call (the clock)
        0x48, 0x8B, 0x5C, 0x24, 0x50, 0x48, 0x8B, 0x74, 0x24, 0x60, 0x48, 0x83, 0xC4, 0x40, 0x5F, 0xC3,
    ];

    #[test]
    fn finds_the_resource_words_a_system_without_rows_passes_on() {
        let code = asm(DAYTIME, 0x30b1d0);
        assert_eq!(iterator_init(&code), Some((0x9ce8d0, (Register::RSP, 0x20))));
        // Word 0 is the context (passed from rsi, not the buffer), then the resources.
        assert_eq!(calls_on_words(&code, (Register::RSP, 0x20)), vec![(1, 0xeaff80), (1, 0xeb8750), (2, 0xee32f0), (2, 0xee2f90)]);
        assert_eq!(iterator_calls(&code), None, "no rows, so no next");
    }

    #[test]
    fn finds_what_a_function_stores_and_compares() {
        // call ...; mov [rdi+48h],rax; cmp rax,[r15]: the clock's time of day.
        let f = asm(&[0xE8, 0xEE, 0x8F, 0xFC, 0xFF, 0x48, 0x89, 0x47, 0x48, 0x49, 0x3B, 0x07, 0x7C, 0x09], 0xee317d);
        assert_eq!(stored_and_compared(&f), Some(0x48));
        assert_eq!(stored_and_compared(&asm(DAYTIME, 0x30b1d0)), None);
    }
}
