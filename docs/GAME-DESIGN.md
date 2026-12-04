# Game design

Working title: **Shred Planet**.

## The pitch (Lasse, 2026-12-03)

Multiplayer roguelike skateboarding game on a small planet. Vampire Survivors meets Tony Hawk's Pro Skater. Players
skate around the planet doing tricks to get points. Points are experience: fill the bar, level up, choose one of three
power-ups or skill upgrades. Power-ups can be new tricks, new skateboards, new skateboard accessories, stat upgrades
and other exciting stuff. Doing tricks is also the main way of dealing damage to other players or enemies. Killed
enemies or players give points too. Points drop on the ground and have to be picked up to be earned. Tricks and
combos are shown the way most skating games show them.

Decisions made with Lasse the same day:

- A web app (TypeScript, three.js), built on Tinyplanet's Pocket world and the web port of Featherless's skateboard.
- Nobody gets off their board.
- The player is a bear (`BearGeneric`), with a helmet.
- Our own multiplayer: a small Node server runs each room.
- Timed rounds with respawns; the highest score wins.
- The planet is "a miniature planet that was terraformed by skaters", much more skate than nature. Some nature
  stays: it is what the skaters left over.

Everything below is the first version's reading of that pitch. The numbers are starting points and all live in
`src/shared/rules/`.

## The loop

1. **Skate.** Push, carve, ollie, flip, grind, pop off transitions. The controls and feel are Featherless's.
2. **Combo.** Each trick adds its points and one to the multiplier. Land and you have a moment (the link window) to
   start the next trick; let it run out and the combo is **banked**: points × multiplier. Bail and it is lost.
3. **Banking is the attack.** A banked combo goes off as a **shockwave** around the skater. The bigger the combo, the
   wider and harder it hits. Enemies and other players in it take damage.
4. **Kills drop points.** A dead enemy or player leaves **orbs** on the ground. Skate over them to earn them.
5. **Points are XP.** Banked combos and collected orbs both add to your score, and the same number fills the XP bar.
6. **Level up.** A full bar offers three cards. Pick one. The world does not pause and neither do you: you keep
   skating, shielded, while you choose (at most 6 s, then the first card is taken for you). So the cards are picked
   with keys that skating does not use.
7. **The round ends** after 5 minutes. Highest score wins. Levels and upgrades reset for the next round, on a new
   planet.

## Controls

The web skateboard's own, unchanged, on keyboard, gamepad and touch.

| | Keyboard | Gamepad | Touch |
|---|---|---|---|
| Steer and push (camera-relative) | WASD / arrows | left stick | floating stick, left half |
| Crouch and charge an ollie | hold Space | hold A | hold the Action button |
| Ollie | release | release | release |
| Flip trick | draw it on the stick just before releasing | same | same |
| Spin in the air | stick left / right | same | same |
| Grind | land on a rail, a ledge, a coping or a kerb; the board's angle picks the style | | |
| Level-up card (while you keep skating) | 1 / 2 / 3 | X / Y / B: the left, top and right button for the left, middle and right card | tap the card |
| Pause | Esc or P | Start | the pause button |
| Mute | M | | |

Stick gestures (on screen, any stance): ← kickflip, → heelflip, ↓ pop shove-it, ↓← varial kickflip, ↓→ varial
heelflip, ↓↑ 360 shove-it, ←·← double kickflip, →·→ double heelflip, ↓←↑ 360 flip, ↓→↑ laser flip, ↑←↓ hardflip,
↑→↓ inward heelflip, ↑↓ impossible. A gesture for a trick you have not unlocked is a plain ollie.

## Tricks and points

Base points (before repeats decay within a combo): ollie 50, flip 200, varial 350, big flip 600, a 180 of spin 150,
a grind 150 to 225 by style (50-50 and boardslide 150, 5-0 and nosegrind 175, noseslide and tailslide 200, smith and
crooked 225) plus 120 per second for its first 8 seconds, air off a transition 300 plus 100 per metre. **A grind
lasts 12 seconds at most** (its 8 paid seconds and 4 more): then the line lets go of the board, as a closed one (a
bowl's coping, a kerb round a block) otherwise never would. The rider pops off it as if they had jumped (off a kerb
round a block onto the street, off a bowl's coping into the bowl, off an open rail where the stick is held), with no
trick scored for the pop; the sparks stop and the link window runs as after any grind, so the combo banks unless
something else is landed in time. In the grind's last 2 seconds the combo's link bar shows the time left, draining
and blinking. You may grind again at once, the same line too: a new grind, and a repeat in the combo. The room takes
no grind reported longer than 13 s. A repeat within one combo is worth 75 % of the last time. Link window 1.6 s.

**A kerb takes your board only when you put it there.** In town there is a kerb on both sides of every street, so
rolling close to one, or off the pavement over its edge, never starts a grind. Pop onto it (an ollie, a jump off a
rail, a launch off a lip) or drop onto it from something higher than a kerb. Once you grind a kerb it carries you
round the corner. Copings, ledges and park rails take a board as they always did.

You start with: ollie, kickflip, pop shove-it, spins, the 50-50, the boardslide and airs off transitions.
Everything else is unlocked by upgrades.

The numbers themselves are in `src/shared/rules/`; where this page and the code disagree, the code is right.

## Health, damage, death

- 100 HP. A hit gives 0.6 s of mercy. Out of combat for 6 s, you regenerate 4 HP a second.
- **Shockwave** on banking `total` points: damage `total × 0.06`, radius `clamp(4 + total / 400, 4, 16)` metres,
  falling off linearly to half at the edge. Other players take 40 % of it. A combo under 150 points makes no wave.
- **Grinding** throws sparks: 20 damage a second to enemies within 2.5 m.
- **Ramming** an enemy at over 6 m/s: 15 damage and it is knocked back; you take nothing.
- **Enemies** hurt by touch (and the spitter by its shots).
- **Bailing** (a flip landed before the board came round, water, a hard slam: a wall, a rock or a trunk met at
  5.5 m/s or more) loses the combo and stuns you for 0.8 s (the board coasts on, you cannot steer). Water puts you
  back on the nearest shore where a board left alone stays, the board standing still there until the stun ends:
  ground you can ride, nearly level, 3 m from the water all round, off every building's lot and out of every skate
  piece, facing away from the sea with 4 m clear ahead (the same place for the same spot in the water; a spawn point
  when no such shore lies within 40 m).
- **Dying** drops 25 % of your score as orbs where you fell (you lose them; dying in the water, on the shore you
  would be put back on), keeps your level and upgrades for the
  round, and you respawn after 3 s somewhere away from the fight with 2 s of shield. The last player who hit you
  within 5 s gets a 300-point kill bonus as orbs on top, kept for them alone for 8 s.

## Enemies

Low-poly creatures in the planet's style, built in code. They come in waves that grow over the round and they spawn
over the horizon, never in view.

| | HP | Speed | What it does |
|---|---|---|---|
| **Grub** | 30 | 4.5 m/s | Swarms the nearest skater. 8 damage by touch. Drops 20. |
| **Brute** | 160 | 3 m/s | Slow, wide, shrugs off small hits (a single hit under 15 does nothing). 20 damage. Drops 120. |
| **Spitter** | 50 | 3.5 m/s | Keeps 12 m away and lobs a slow blob every 2.5 s (12 damage; 6 by touch). Drops 60. |

Enemy HP and count scale with the minute of the round and the number of players: HP × (1 + 0.2 × minute) × (1 + 0.1
per extra player); the count aims at (8 + 6 × minute) × (1 + 0.5 per extra player). A wave arrives every 5 s,
spitters from 0:45, brutes from 1:30. At most 120 alive.

In town they keep to the streets and squares. No enemy ever stands where a building stands: they find their way
round the blocks to the nearest skater, a knock-back never puts one inside a building, and a spitter's blob stops at
the first building in its way.

## Orbs

Worth 20 to 300 points. They lie where they dropped for 40 s, blinking for the last 8. A drop scatters them up to
2.5 m round where it fell, at least 0.3 m apart, and only where a board can get them: ground you can ride (dry land
of the main landmass or concrete), a metre clear of every building's lot, never in the sea. Within your magnet radius
(3 m to start) they fly to you. The server decides who got one.

## Levelling

Level `n` to `n + 1` costs `400 + 250 × n` points (level 1 → 2: 650). Each level-up offers three different cards drawn
by weight from what you can still take.

Upgrade families (39 cards: every trick unlock is a card of its own; the others have up to 3–5 levels where it
makes sense):

- **Tricks.** Unlock a flip or a grind style (heelflip, varials, 360 shove-it, doubles, 360 flip, laser flip,
  hardflip, inward heelflip, impossible; 5-0, nosegrind, crooked, smith, noseslide, tailslide). Harder tricks score
  more, so they hit harder.
- **Boards.** One at a time; taking another swaps it. *Cruiser* (top speed up, wider turns), *Popsicle* (higher
  ollies, faster flips), *Fire deck* (shockwaves leave burning ground), *Ice deck* (shockwaves slow what they hit),
  *Heavy deck* (ramming does triple, and stuns).
- **Accessories.** Stack with anything. *Spiked wheels* (touching enemies hurts them), *Magnet trucks* (magnet
  radius), *Sparkler rails* (bigger, hotter grind sparks), *Rocket tail* (a burst of speed after every landed
  combo), *Bell* (your wave pulls orbs in).
- **Stats.** Max HP, regeneration, armour, shockwave radius, shockwave damage, multiplier growth, link window, XP
  gain, push speed.
- **Wild.** *Aftershock* (a second, smaller wave half a second later), *Chain* (a wave that kills arcs to the nearest
  enemy), *Orbit boards* (little boards circle you and cut), *Second wind* (once a round, survive a killing blow),
  *Thorns helmet* (touch damage is reflected).

## The planet

A fresh random Pocket world each round (Tinyplanet's Pocket preset with its Meadow, Autumn and Highland
environments), sized tiny to small: a radius of 78 to 112 m, a lap in about a minute. A world whose biggest piece
of land is too small or too broken up is rolled again, because the sea is out of bounds.

- **The ground** is the terrain itself: hills to pump and jump.
- **Skate spots** are scattered over the land and gathered at villages, deterministic from the world seed: rails
  (flat, rainbow), ledges (long, curved), manual pads, kickers, rollers, quarter pipes, spines and pyramids, alone or
  in lines of up to three, and a funbox with one big piece (a mini ramp, a big quarter) on each village square. Each
  stands on a pad of its own.
- **Rocks, houses and tree trunks** are solid, and so is the middle of a fir. Leaves and bushes are not: a wood is a
  slalom, and forests are thinned so there is room to ride. Hit something solid hard and you bail.
- **The sea** is out of bounds: ride in and you bail back to the shore.

### Where it is going: a city planet, terraformed by skaters

The above is the first planet: a nature map with skate pieces on pads (`?terraform=0` still plays it). It is being
rebuilt into a planet the skaters have poured, paved and built on. The game plays on the city now: its streets,
kerbs and squares are poured, a building stands on every lot, lamps line the streets and the open ground has its
benches, trees and market stalls. The Loop is the main street, and you start on a street. Between buildings the
camera pulls in rather than end up inside one. Every square has something to skate, set out in lines: a kicker
into a quarter pipe, ledges and manual pads, a street course on the big plaza, aisles of ledges between the
market's stalls, a carousel of pieces round the middle plaza's tower. The park is a concrete mound with one or two
pools sunk into its top, and the Loop is painted through town as one broad line with arrows. Still to come: raised
medians to grind and dropped kerbs at the corners. Where it is going:

1. **From orbit** you can tell at a glance who owns it: three quarters of it is city, its streets gathered round one
   big landmark, a concrete line right round the planet, bowls sunk in like craters, painted lines and coloured
   coping.
2. **On the ground** you are never more than a few seconds from something to skate, and things link: a line can go
   on for a whole lap.
3. **The ground itself is skate shapes**: kerbs, ledges and squares, poured concrete and shaped earth, not a
   landscape with furniture on it.
4. **It is still a little planet**: one wild quarter of sea, hills and trees, where the city ends at a quay or a
   gate.

**Three quarters city** (Lasse, 2026-12-03: "Planets should be 75% city"). That is read here as three quarters of
the planet's surface, with the sea and the wild land as the rest; the share is one number in the city plan.

**A town that grew** (Lasse, 2026-12-03, on seeing the first city from orbit: "I am not a huge fan of how inorganic
the city layout is. It is very symmetric and roads are either straight or perfect curves"). That is read here as
the same kind of town, but not one drawn with a compass and a ruler, and that is the town you play: its
neighbourhoods are of uneven shape and size, fitted together round the middle like cells, so no two corners are
alike; its big streets bend and swing through their junctions without a sharp turn; its rows of houses turn with
the street; and the middle sits a little off-centre. How far that goes is one number in the city plan.

What a planet gets:

- **The city**: everything within 120 degrees of its centre ("more roads and buildings", laid out after the city in
  his swinging game "but with more open plazas instead of some of the tall buildings"). It is planned like a town
  that grew from its middle: neighbourhoods of uneven shape and size fitted together round a central plaza where
  the landmark stands, each with streets of its own, a name and a square. The big streets bend and run through the
  neighbourhoods' corners: the Ring, an oval boulevard round the central plaza; the main street's two boulevards
  from the city's gates to the Ring; avenues from the Ring out to the edge and one across town; and an edge road
  that follows the city's outline and its quays. Downtown and midtown lie round the centre, then an old town of
  narrow lanes, homes, and a harbour of sheds on the shore; the rows of houses turn with their streets. Where that
  city has towers this one has room to skate: the middle is a plaza, every neighbourhood has a square, about one
  neighbourhood in six is open altogether (the skate park with its bowls, a big plaza, a market), and the
  buildings stay low but for a few landmarks to steer by. Kerbs grind round corners. The plan is data in the
  shared world, so every player and the room stand in the same streets.
- **The Loop**: one closed line round the whole planet. In town it is the main street: in by one gate, along a
  boulevard to the Ring in the middle, round it, and out by another gate. In the wild quarter it is poured
  concrete, graded smooth, its turns banked, with rollers to pump, gaps, and curbs to grind for tens of metres.
- **Plazas**: the city's squares, with the rails, ledges, boxes and ramps set out in lines that work.
- **Bowls** sunk in the ground, in the parks and out in the hills: round, kidney, capsule, with coping to grind all
  the way round.
- **The wild quarter**: the sea, hills and groves, the Loop's best stretch, and the planet's specials.
- **Two or three specials**, different from planet to planet: a snake run down a hillside, a big half pipe the Loop
  runs through, a volcano with a bowl for a crater, a quarter-pipe sea wall, a mega ramp off the highest hill, a
  pump track.
- **Set dressing**: floodlights at the bowls, flags, markings you can read from orbit, a shop shack.

All of it is ground in the shared world: the room puts players, orbs and enemies on the same surface a board rides.

## What is on screen

- **Combo**, centre-low: trick names joined with " + ", the running points and × multiplier, the link window as a
  bar, the banked total popping, "Bail!" in red.
- **XP bar** along the top with the level; it flashes on level-up.
- **Health** bottom-left. **Timer and score** top-right, with the top three and your place.
- **Level-up cards**: three across, name, family colour, one line of what it does, the level it would be.
- **In the world**: damage numbers on what you hit, orbs, the wave as an expanding ring, names over other skaters.
- **Round end**: the scoreboard, best combo, kills, then the next planet.
- **The title** is the logo, the planet and Play: the column on the left (logo, tagline, name, room code, Solo,
  Play, the connection line) and the planet, slowly orbited, framed whole in the room to its right with nothing over
  it (on a phone held upright the column stands at the foot and the planet above it). Under Play a "How to play"
  button and one line of the three things to know first, in the words of the input in use (keyboard: "WASD to push
  and steer · hold Space, let go to ollie · draw on WASD as you let go to flip"; a gamepad and touch name the stick,
  A and the Action button). The button opens the full help (the paragraph, the controls table, the flips) over the
  planet's side, or over the whole screen when the title is one column; it closes by the button, its Close button,
  Esc or a press outside it, and Play works while it is open.
