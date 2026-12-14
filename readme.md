# Deep Rock Galactic Save Lab

**[Open Deep Rock Galactic Save Lab](https://francy02.github.io/deep-rock-galactic-save-lab/)**

Deep Rock Galactic Save Lab is a free browser save editor for Deep Rock Galactic Steam saves through **Season 07: Contingency Protocol**. Open a `.sav` file to edit credits, minerals, class progression, the Performance Pass, weapon maintenance, the Jetty Boots leaderboard, and overclock schematics, which you then forge in the game. You can also unlock cosmetics, victory poses, pickaxe parts and Abyss Bar drinks, buy weapons, grenades and upgrades, and edit game statistics. Paid DLC items are never offered. Each dwarf has its own page with level, weapons, grenades, tools, appearance and statistics. Review the changes before downloading an edited copy. The save is processed on your device.

The editor follows your browser language and offers a manual language menu. It supports English, Italian, German, French, Spanish, and Brazilian Portuguese. Item, cosmetic and statistic names come from the English game catalog.

- [Italiano](https://francy02.github.io/deep-rock-galactic-save-lab/it/)
- [Deutsch](https://francy02.github.io/deep-rock-galactic-save-lab/de/)
- [Français](https://francy02.github.io/deep-rock-galactic-save-lab/fr/)
- [Español](https://francy02.github.io/deep-rock-galactic-save-lab/es/)
- [Português (Brasil)](https://francy02.github.io/deep-rock-galactic-save-lab/pt-br/)
- [Sitemap](https://francy02.github.io/deep-rock-galactic-save-lab/sitemap.xml)

## Build and test

With Node.js 22 or newer:

```sh
node tools/build_web.mjs dist/web
node --test tests/*.test.mjs
```

Serve `dist/web` with a local static HTTP server to preview the site. The [GitHub Pages workflow](.github/workflows/pages.yml) builds, tests, and deploys changes from `main`.

Game data lives in [game_data.json](game_data.json). See [catalog maintenance](tools/README.md) to update it from an installed copy of the game.

## Credits and license

Save Lab is maintained by [Francy02](https://github.com/Francy02). The save format and catalog work build on [AnthonyMichaelTDM's DRG Save Editor](https://github.com/AnthonyMichaelTDM/DRG-Save-Editor), [robertnunn's original project](https://github.com/robertnunn/DRG-Save-Editor), and [Xeltra233's Season 07 work](https://github.com/AnthonyMichaelTDM/DRG-Save-Editor/pull/124). [MrMarble's DRG Editor](https://github.com/MrMarble/drg-editor) inspired the browser workflow.

Save Lab is an independent project. The source is available under [GPL-3.0](LICENSE).

The [official Deep Rock Galactic site](https://www.deeprockgalactic.com/) inspired the palette and type. [Raleway](web/raleway-OFL.txt), [Abel](web/abel-OFL.txt) and [Barlow Condensed](web/barlow-condensed-OFL.txt), which stands in for the site's licensed Rift Soft headings, are available under the SIL Open Font License.

The resource, class, promotion, forge, equipment and statistics images in [web/img](web/img) are Deep Rock Galactic artwork © Ghost Ship Games, resized from the assets of [MrMarble's DRG Editor](https://github.com/MrMarble/drg-editor). Save Lab is not affiliated with Ghost Ship Games. The pickaxe and save icons were drawn for this project. The [GitHub icon](https://fontawesome.com/icons/github?f=brands&s=solid), also used by MrMarble's editor, is from Font Awesome Free by Fonticons, Inc. under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
