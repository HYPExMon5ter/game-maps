# Languages and custom translations

Game Maps includes English, Simplified Chinese, Russian, Spanish and Brazilian
Portuguese. On first launch it checks your Windows language. If it doesn't have a
match, the question cycles through the available languages and the buttons stay in
place. Choose one before setting up the map and deciding whether to share analytics.

Use **Settings → General → Language** to change it later. The launcher, overlay and
second map window update together. Existing installations keep their saved settings.
Changing the language leaves your pins, notes, progress and game
settings intact. Search works with translated and English pin names.

## Customize a few words or translate the whole app

1. Choose the built-in language you want as a starting point.
2. Under **Language**, expand **Custom translations** and choose **Save template**.
3. Open the UTF-8 JSON file in a text editor. Change `name` to the label you want
   in the language list. Keep the English keys on the left and edit the text on
   the right. You can delete entries you don't want to override.
4. Choose **Import file**. To update that translation later, choose **Replace file**.

For example, this file changes three labels and keeps English for everything else.

```json
{
  "name": "My map",
  "base": "en",
  "messages": {
    "Track": "Follow",
    "Tracking": "Following",
    "Teleported to {{target}}": "Arrived at {{target}}"
  }
}
```

- `base` is one of `en`, `zh-CN`, `ru`, `es` or `pt-BR`. It supplies missing
  translations and regional number and date formats.
- Keep each placeholder, including its double braces. You can move
  `{{target}}` to a different part of the sentence. Keep all occurrences.
- The file can be up to 1 MiB. Give it a nonempty name up to 64 characters.
  Use plain text up to 4,096 characters per message. For a line break use `\n`.
- Unknown keys are ignored. The app needs at least one known message. A rejected
  replacement leaves your previous translation in place.
- One custom translation can be installed at a time. Selecting a built-in language
  keeps it available. To delete the imported copy, choose **Remove** and confirm.

Player names, custom pins, notes and text received from a game or another player
keep their original wording. If a map update adds unfamiliar names, those names
can appear in English until the corresponding translations arrive.

## For contributors

The built-in translations are in `apps/overlay/src/i18n`, one JSON file a language with the
English text as the key. Names of places, items and creatures are the ones each game uses in
that language, not translations of our own: look them up in the game's files. Where one
English word is a different thing in two games, `terms.json` holds the game's own.

Thanks to [XAHTEP-BNA](https://github.com/HYPExMon5ter/game-maps/issues/28#issuecomment-7729916150)
for the Russian terminology, screenshots and Grounded 2 map references.
