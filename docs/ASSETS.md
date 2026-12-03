# Assets

Every model, texture and sound in the repository, what it is and where it came from. **This file must list every
asset: whoever adds, replaces or removes one updates it in the same change** (see `CLAUDE.md`). Paths are relative to
the repository root. The repository is public: add only what we may publish.

Code reaches files in `public/` through the engine's `assetUrl` (`src/engine/render/look.js`), so they load from every
page (`index.html`, `dev/yard.html`) in development and in a build served from a sub-folder.

## Models

| File | What it is | Where it came from |
|---|---|---|
| `public/models/SneakySasquatch_Skateboard.fbx` | The skateboard: `Board` (deck, grip, risers, bolts; origin at the deck centre) and `Trucks` with `Wheel_01` … `Wheel_04` (each turns on its own centre about its X). Centimetres, drawn at 0.8 as Featherless imports it: 1.20 m long, 0.27 m wide, wheels of 4 cm radius. Materials named after their colour. Drawn by `src/skate/look.js` (`setBoardColors`, `spinBoardWheels`). | Triband, *Featherless* (`Assets/Art/Models/Vehicles/SneakySasquatch_Skateboard.fbx`, 0578d599d, 2026-12-02). Unchanged. Replaces the port's `Skateboard.fbx`. |
| `public/models/Skatepark.fbx` | Featherless's skatepark: ramps (`SPVERT_<name>_<boost>` meshes are ridable transitions), rails and ledges (`SPGRIND_<name>`, with `SPRAILPT_<name>_NN` points along each rail), ground and decor (centimetres). The yard (`dev/yard.html`) uses five pieces of it. | Triband, *Featherless* (`Assets/Art/Models/Environment/Skatepark`), via `flamingo-jobs-web` at `fa6d1a2`. Unchanged. |
| `public/models/bear.glb` | The player: a bear with a helmet. 19 bones named after the Sasquatch skeleton the skate code expects, one skinned mesh with vertex colours (alpha 0 marks the helmet's shell, which the game can tint per player), and 28 skate animations: the 19 takes plus 9 mirrored ones for riding fakie. Metres, Y up, faces +Z, 1.63 m tall. | Built in Blender by `art/bear/build_bear.py` from `art/bear/src/BearGeneric.fbx` and the skate takes of Triband's *Featherless* (`Sasquatch_Skateboard_Animations.fbx`, not in this repository), retargeted onto the bear; checked by `art/bear/verify.mjs`. Made with Claude, 2026-12-03. |
| `art/bear/src/BearGeneric.fbx` | The bear as modelled: the build's source. | Triband, the "versus" project (`Assets/Models/Humanoids/BearGeneric.fbx`). Unchanged. |
| `art/bear/renders/*.png` | Contact sheets from the build: the bear beside the Sasquatch at nine telling frames. | Rendered by `art/bear/build_bear.py`. |

Not brought over from the web port: `Skateboard_Rig.fbx` (no code uses it), the upstream rider `Sasquatch_Rig.fbx` and
its baked clips (our rider is the bear; `src/rider/headlessAvatar.ts` keeps only the skate clips' lengths, as numbers).

## Sounds

All from Triband, *Featherless* (its `SkateboardAudioData` and default landing sounds), via `flamingo-jobs-web` at
`fa6d1a2` (`skateshop/public/models/sfx/`). Unchanged. Played by `src/skate/audio.js`.

| File | What it is |
|---|---|
| `public/models/sfx/Skateboard_Loop.mp3` | The wheels rolling (a loop; its level and pitch follow speed) |
| `public/models/sfx/Skateboard_Push_0.mp3` … `_3.mp3` (4 files) | A foot pushing off |
| `public/models/sfx/Skateboard_Ollie_0.mp3` … `_3.mp3` (4 files) | The tail popping an ollie |
| `public/models/sfx/Skateboard_Land_0.mp3` … `_4.mp3` (5 files) | The wheels landing (as loud as the impact) |
| `public/models/sfx/Skateboard_Grind_Metal.mp3` | Grinding on metal (a loop) |
| `public/models/sfx/Skateboard_Grind_Metal_Start.mp3` | Locking onto a rail |
| `public/models/sfx/Land_Default_0.mp3` … `_3.mp3` (4 files) | A body landing (loaded with the board's sounds, kind `impact`) |

## Icons

| File | What it is | Where it came from |
|---|---|---|
| `public/favicon.svg` | The browser tab icon: a little planet under a skateboard. | Drawn as SVG by hand for this repository (Claude, 2026-12-03). |
