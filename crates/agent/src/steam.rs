//! The Steam session a game is in, through the flat C API of the `steam_api64.dll` the game
//! loaded itself: which lobby the player is in (everyone in a multiplayer session shares
//! it, so it's the session's id), who owns it, its members, and their Steam names.
//!
//! Every function is looked up by its exported name; the versioned interface accessors
//! (`SteamAPI_SteamFriends_v018` and so on) are found by their name's prefix, so a game
//! shipping another Steamworks version still works. Only getters are called, which
//! Steamworks allows from any thread.

use std::ffi::{c_char, c_void, CStr};

use windows::core::{s, PCSTR};
use windows::Win32::Foundation::HMODULE;
use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};

type Accessor = unsafe extern "C" fn() -> *mut c_void;
type GetSteamId = unsafe extern "C" fn(*mut c_void) -> u64;
type GetFriendGamePlayed = unsafe extern "C" fn(*mut c_void, u64, *mut FriendGameInfo) -> bool;
type GetPersonaName = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type GetFriendPersonaName = unsafe extern "C" fn(*mut c_void, u64) -> *const c_char;
type GetLobbyOwner = unsafe extern "C" fn(*mut c_void, u64) -> u64;
type GetNumLobbyMembers = unsafe extern "C" fn(*mut c_void, u64) -> i32;
type GetLobbyMemberByIndex = unsafe extern "C" fn(*mut c_void, u64, i32) -> u64;

/// `FriendGameInfo_t`.
#[repr(C)]
#[derive(Default)]
struct FriendGameInfo {
    game_id: u64,
    ip: u32,
    game_port: u16,
    query_port: u16,
    lobby: u64,
}

/// What the player's session looks like right now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lobby {
    pub id: u64,
    /// Who hosts it, and their Steam name.
    pub owner: u64,
    pub owner_name: Option<String>,
    /// This player owns it: they're hosting.
    pub owned: bool,
    /// The other members' Steam names.
    pub others: Vec<String>,
}

pub struct Steam {
    user: *mut c_void,
    friends: *mut c_void,
    matchmaking: *mut c_void,
    get_steam_id: GetSteamId,
    game_played: GetFriendGamePlayed,
    persona_name: GetPersonaName,
    friend_name: GetFriendPersonaName,
    owner: GetLobbyOwner,
    members: GetNumLobbyMembers,
    member: GetLobbyMemberByIndex,
}

// The interface pointers are process-wide singletons Steamworks hands out.
unsafe impl Send for Steam {}
unsafe impl Sync for Steam {}

/// The first export of `module` whose name starts with `prefix`.
unsafe fn export_with_prefix(module: HMODULE, prefix: &[u8]) -> Option<usize> {
    let base = module.0 as usize;
    let dos = &*(base as *const windows::Win32::System::SystemServices::IMAGE_DOS_HEADER);
    let nt = &*((base + dos.e_lfanew as usize) as *const windows::Win32::System::Diagnostics::Debug::IMAGE_NT_HEADERS64);
    let dir = nt.OptionalHeader.DataDirectory[0];
    if dir.VirtualAddress == 0 {
        return None;
    }
    let exports = &*((base + dir.VirtualAddress as usize) as *const windows::Win32::System::SystemServices::IMAGE_EXPORT_DIRECTORY);
    let names = std::slice::from_raw_parts((base + exports.AddressOfNames as usize) as *const u32, exports.NumberOfNames as usize);
    for &name in names {
        let name = CStr::from_ptr((base + name as usize) as *const c_char);
        if name.to_bytes().starts_with(prefix) {
            return GetProcAddress(module, PCSTR(name.as_ptr() as *const u8)).map(|f| f as usize);
        }
    }
    None
}

unsafe fn function<T: Copy>(module: HMODULE, name: PCSTR) -> Option<T> {
    let f = GetProcAddress(module, name)?;
    Some(std::mem::transmute_copy(&f))
}

unsafe fn accessor(module: HMODULE, prefix: &[u8]) -> Option<*mut c_void> {
    let f: Accessor = std::mem::transmute(export_with_prefix(module, prefix)?);
    Some(f()).filter(|p| !p.is_null())
}

unsafe fn text(p: *const c_char) -> Option<String> {
    (!p.is_null()).then(|| CStr::from_ptr(p).to_string_lossy().into_owned()).filter(|s| !s.is_empty())
}

impl Steam {
    /// The game's Steamworks, once the game has started it.
    pub fn load() -> Option<Self> {
        unsafe {
            let module = GetModuleHandleA(s!("steam_api64.dll")).ok()?;
            Some(Self {
                user: accessor(module, b"SteamAPI_SteamUser_v")?,
                friends: accessor(module, b"SteamAPI_SteamFriends_v")?,
                matchmaking: accessor(module, b"SteamAPI_SteamMatchmaking_v")?,
                get_steam_id: function(module, s!("SteamAPI_ISteamUser_GetSteamID"))?,
                game_played: function(module, s!("SteamAPI_ISteamFriends_GetFriendGamePlayed"))?,
                persona_name: function(module, s!("SteamAPI_ISteamFriends_GetPersonaName"))?,
                friend_name: function(module, s!("SteamAPI_ISteamFriends_GetFriendPersonaName"))?,
                owner: function(module, s!("SteamAPI_ISteamMatchmaking_GetLobbyOwner"))?,
                members: function(module, s!("SteamAPI_ISteamMatchmaking_GetNumLobbyMembers"))?,
                member: function(module, s!("SteamAPI_ISteamMatchmaking_GetLobbyMemberByIndex"))?,
            })
        }
    }

    /// The player's Steam account id (the low half of their Steam id), which names their
    /// folder under Steam's `userdata`.
    pub fn account_id(&self) -> Option<u32> {
        let id = unsafe { (self.get_steam_id)(self.user) };
        (id != 0).then_some(id as u32)
    }

    /// The player's own Steam name.
    pub fn player_name(&self) -> Option<String> {
        unsafe { text((self.persona_name)(self.friends)) }
    }

    /// The lobby the player is in, if any (none in an offline game).
    pub fn lobby(&self) -> Option<Lobby> {
        unsafe {
            let me = (self.get_steam_id)(self.user);
            let mut info = FriendGameInfo::default();
            if me == 0 || !(self.game_played)(self.friends, me, &mut info) || info.lobby == 0 {
                return None;
            }
            let count = (self.members)(self.matchmaking, info.lobby).clamp(0, 64);
            let others = (0..count)
                .map(|i| (self.member)(self.matchmaking, info.lobby, i))
                .filter(|&m| m != 0 && m != me)
                .filter_map(|m| text((self.friend_name)(self.friends, m)))
                .collect();
            let owner = (self.owner)(self.matchmaking, info.lobby);
            let owner_name = (owner != 0).then(|| text((self.friend_name)(self.friends, owner))).flatten();
            Some(Lobby { id: info.lobby, owner, owner_name, owned: owner == me, others })
        }
    }
}
