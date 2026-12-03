# The bear

`public/models/bear.glb` is the player: `src/BearGeneric.fbx` (Triband, "versus" project) re-rigged to the Sasquatch's
skeleton contract and given every Sasquatch skate take, so the vendored `src/skate/rider.js` drives it unchanged.

The Sasquatch files it is built from are not in this repo (not ours to publish). The scripts take their paths.

## Commands

From the repo root:

```bash
# Build (one background Blender run; deterministic, the same bytes every run)
"C:\Program Files\Blender Foundation\Blender 5.1\blender.exe" --background --factory-startup \
  --python art/bear/build_bear.py -- \
  art/bear/src/BearGeneric.fbx <Sasquatch_Rig.fbx> <Sasquatch_Skateboard_Animations.fbx> public/models/bear.glb \
  [--render art/bear/renders --board <Skateboard.fbx>]

# Check (exit code 1 on any failure)
node art/bear/verify.mjs <Sasquatch_Rig.fbx> <dir with upstream's Sasquatch_Skating-*.json clips> [public/models/bear.glb]
```

The sources: `Sasquatch_Rig.fbx` and `Skateboard.fbx` from the skate shop's `public/models/`,
`Sasquatch_Skateboard_Animations.fbx` from its `art/` (the same file as Featherless's), and the clips from its
`public/models/clips/` (baked by its `scripts/bake-skate.mjs`).

## The result

- Nodes: `Bear_Rig` (scene root, identity) > `Bear` (the skinned mesh) and `Root` > `Skateboard`, `Spine_01` > ...
  Y up, metres, facing +Z at rest, soles on y = 0, 1.631 m tall with the helmet.
- 19 bones: `Root` (on the ground, the Sasquatch's rest frame) > `Skateboard` (the Sasquatch's) and `Spine_01` (the
  bear's pelvis) > `Spine_02` > `Spine_03` > `Neck` > `Head`, `Spine_03` > `Shoulder_*` > `Elbow_*` > `Hand_*`,
  `Spine_01` > `Thigh_*` > `Shin_*` > `Foot_*`.
- One mesh `Bear` (body and helmet joined, the helmet on `Head` alone), at most 4 weights per vertex, normalised. One
  white material `Bear`, no textures. The colours are in `COLOR_0` (RGBA, linear, from the source's hex-named materials,
  per face corner so borders stay hard); alpha is 0 on the helmet's shell (source materials `00958C` and `00625C`),
  where the game tints it per player, and 1 elsewhere.
- 28 animations with the bare clip names (`Idle`, `Push_Slow`, ..., `Idle_Mirror`, ...), keyed on every 30 fps frame,
  durations exactly upstream's.

## How

All the work happens in the Sasquatch's armature space (Blender's import of its FBX, z up, the rider facing -y at
rest). The glTF exporter's y-up turn maps that space onto exactly the space three.js's FBXLoader gives the Sasquatch
under upstream's avatar root (checked: bone for bone), so the bear can go into the same `avatar.root` with no extra
rotation or scale.

**The bear.** Imported, body and helmet joined in world space, scaled by 0.76 (2.145 m to 1.63 m) and set on its
soles. Its bones keep their own rest frames, renamed (table below), under a new `Root` that also carries `Skateboard`;
both copy the Sasquatch rig's rest frames exactly.

**The head, re-seated.** The source bear's bind pose has its head tipped back: from the Head joint to the centre of
its muzzle (the `A4847D` vertices) the face points 44.5 degrees above level. The retarget copies the Sasquatch's head
turn away from its T-pose (where the Sasquatch looks level), so that 44.5 degrees rode along in every frame and the bear
looked at the sky. The build now pitches the neck (35 %, 16.3 degrees) and the head (65 %, 30.2 degrees) forward in the
bind pose until the muzzle points 2 degrees below level, bakes the mesh in that pose and makes it the rest pose. The
helmet is weighted to `Head` alone and moves with it. Splitting the turn over two joints keeps the throat and the back
of the neck smooth (checked on close renders from the side and from behind). The rest height rises 2 mm (1.629 to
1.631 m).

**The scale.** The brief's first guess (the bear's hip-to-sole as long as the Sasquatch's, 0.715 m) makes the bear
1.87 m tall, because its rig puts the hip joints high, at the belly. 0.76 (1.63 m) is a bear about the Sasquatch's
size; its legs are then shorter than the Sasquatch's, so its hips ride lower (below).

**Each frame of each take** (the takes are evaluated with every bone disconnected: a connected Blender bone ignores
its location curves, and the takes move the leg joints by a couple of millimetres that three.js does play):

- `Root` and `Skateboard`: the Sasquatch's armature-space matrices, copied (board scale included).
- Spine, neck, head, arms, feet: each bear bone turned by its Sasquatch bone's world-space turn away from the T-pose
  (`Spine_02`, `Spine_03`; `Neck` and `Head` both from `Head`, the Sasquatch having no neck; `Shoulder_*`, `Elbow_*`,
  `Hand_*`, `Foot_*`). Twist bones, clavicles, fingers and toes are not used.
- Hips: the pelvis turns with `Spine_01`; its position is the nearest to the Sasquatch's (thigh joints on the
  Sasquatch's thigh joints) at which each bear leg is as extended as the Sasquatch's same leg (capped at 98.5 %), so
  the bear crouches as deep as the Sasquatch in proportion and its shorter legs always reach.
- Legs: two-bone IK onto the Sasquatch's ankle, lifted along the foot's turned up by the difference in ankle height
  (bear 0.132 m above its sole, Sasquatch 0.108), so the soles meet the deck where the Sasquatch's do. The knee bends
  on the Sasquatch's knee hinge (its shin's turned lateral axis).
- Soles: the paw is not the Sasquatch's foot. Where the bear's lowest sole vertex (skinned) would be below the deck
  (the Sasquatch's foot within 2 cm of it, the board within 30 degrees of level) or below the Sasquatch's own sole
  (a pushing foot), the paw is first turned flatter toward the board, and if that is not enough the ankle is raised
  along the board's normal. In practice only the raise acts: up to 1.3 cm in a few frames (Ollie, Kickflip, some
  grinds, one Push_Slow_Mirror frame), mostly where the Sasquatch's own sole sinks up to a centimetre into the deck.

**The mirror** (the `_Mirror` clips) is upstream's `bake-skate.mjs`: the whole pose reflected end to end along the
board (y to -y in this space). A body bone takes its partner's pose; its turn from the T-pose becomes
`MY · turn(partner) · MX` (`MX` the body's left/right mirror, `MY` the end-to-end one), which is upstream's
`H MX F MX S` with its T-pose axis swap `S` worked through. Positions are reflected by `MY`. The `Root` keeps its turn,
the `Skateboard` keeps the board's frame and mirrors its motion (`MY R MY` times upstream's board swap), both without
scale, as upstream's JSON has none. The mirrored Sasquatch pose is then retargeted like any other.

**Export.** Each clip is an action keyed on every frame from 0, in its own NLA track; the glTF exporter runs in
`NLA_TRACKS` mode with forced sampling and no animation optimisation, so every frame is kept. The scene frame rate is
set to 30 right before export (each FBX import resets it to its file's; the bear's is 24).

| bear (source) | GLB | driven by (Sasquatch) |
|---|---|---|
| (new) | `Root` | `Root` (copied) |
| (new) | `Skateboard` | `Skateboard` (copied) |
| `Root` | `Spine_01` | `Spine_01` turn; position solved (hips) |
| `Spine01` | `Spine_02` | `Spine_02` |
| `Spine02` | `Spine_03` | `Spine_03` |
| `Neck` | `Neck` | `Head` |
| `Head` | `Head` | `Head` |
| `UpperArm_L/R` | `Shoulder_L/R` | `Shoulder_L/R` |
| `LowerArm_L/R` | `Elbow_L/R` | `Elbow_L/R` |
| `Hand_L/R` | `Hand_L/R` | `Hand_L/R` |
| `UpperLeg_L/R` | `Thigh_L/R` | IK (hinge from `Shin_L/R`) |
| `LowerLeg_L/R` | `Shin_L/R` | IK |
| `Foot_L/R` | `Foot_L/R` | `Foot_L/R` turn, at the IK ankle |

## What verify.mjs measures

Both characters are loaded as the game loads them (the Sasquatch rig through FBXLoader with upstream's JSON clip, the
bear through GLTFLoader), each under its own avatar root group, and posed per 30 fps frame by setting each track's
value straight on its bone (as `bake-skate.mjs` does, not through a mixer).

- **a** one skinned mesh `Bear`, exactly the 19 bones, at most 4 influences and normalised weights, RGBA `COLOR_0`
  with alpha 0 exactly on the helmet-shell colours, one material `Bear`, no images, size under 1.5 MB.
- **b** the 28 animation names; each duration against upstream's JSON clip (within 1 ms).
- **c** the `Skateboard` and `Root` matrices relative to the avatar root against the Sasquatch's (1 mm, 0.2 degrees,
  board scale).
- **d** each ankle (`Foot_*` joint) against the Sasquatch's plus the ankle lift turned with its foot (2 cm); and no
  sole below the deck: the bear's lowest skinned paw vertex along the board's normal, where the Sasquatch's sole is
  within 2 cm of the deck (0.147 m above the board bone, its soles in Idle) and the board is within 30 degrees of
  level (1 cm). "vs Sas" in the table is the bear's sole minus the Sasquatch's at any frame, for information.
- **e** at rest: soles on y = 0, height 1.35 to 1.75 m, the head (helmet aside) centred in front (+Z) of the head joint,
  the muzzle between 8 degrees below and 2 above level.
- **face** every clip and frame: the bear's face (Head joint to the muzzle's skinned centre) against the Sasquatch's (its
  T-pose forward carried by its Head bone's turn), as pitch and yaw differences, within 6 degrees. The table also shows
  both faces' pitch at frame 0.
- **f** b, c and d for the `_Mirror` clips against upstream's `_Mirror` JSON.

## Renders

`renders/contact_profile.png` (across the board: the riders' bodies, faces in profile) and `renders/contact_face_on.png` (along the board: the faces head on): bear and Sasquatch side by side (Workbench,
the bear in its vertex colours), each with the board at its `Skateboard` bone, at Idle, Push_Slow (push frame),
Charge (deepest), Ollie (peak), Airborne (middle), Landing_High (deepest), Grind_5050, Grind_Boardslide and
Idle_Mirror.
