# Privacy

Game Maps asks the first time you open it whether to send anonymous usage counts to
[PostHog](https://posthog.com), so we know how many people use it, what they use and what
breaks. Nothing is sent unless you choose **Share**. To change your answer, use **Share
anonymous usage counts** under Settings, App.

- **When the app starts:** whether this is its first run, whether it started on its own
  (with your system or a game), your Windows build number (nothing on Linux), your language
  (`en`, without the country), and whether automatic updates and the second-monitor map are
  on.
- **When a game connects:** which game, the map data version, and whether it connects
  automatically.
- **When the game closes:** how many minutes you played, how many times you opened the
  map and teleported, and whether you tracked something or played with friends.
- **When something fails:** a fixed category, such as `injection` or `map_download`, with
  the game if there is one. Error messages aren't sent.

Each comes with the app version and a random ID made on your computer. Your name, your
in-game location, your pins, your worlds and your multiplayer sessions are never sent.
Location lookup is off and IP addresses aren't kept. The code is in
[`analytics.rs`](https://github.com/HYPExMon5ter/game-maps/blob/master/apps/overlay/src-tauri/src/analytics.rs).
