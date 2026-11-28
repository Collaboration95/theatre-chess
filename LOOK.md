# Theatre Chess look

Classic sits about 49° above the board with a 39° vertical FOV.
The slight offset toward the h-file separates the projected silhouettes
along each file. White stays at the bottom and the board leaves room
for the robot on either side. The camera gently orbits its look-at point.

Noir drops to about 35° and backs up for a 38° box-seat shot. The
curtains and lintel frame the near edge of the stage. The key light
picks out the grid while low neutral fill preserves the ebony silhouettes.

```text
Side view (+Z toward the audience, X omitted)

 Y          hard key                              noir eye
 ^             *                                     o
 |            /                                  .-´
 |           /                 +-----+       .-´   lintel
 |          /                  |     |   .-´
 |         /                   |    .-´            opening
 |        /                .-´ |     |
 0      [far=====board==near]  |     |
 |   _____stage deck_________________o_____________
 +------ -Z ----- 0 ----- +4 -- +5.05 ---- +Z ----->
                                     footlights
```

Start with the top-level camera, board and pieces. Apply each mode's
overrides when switching views. The noir stage, portal and curtains
belong to one group. Draw the beam with a transparent, depth-tested
shell and disable depth writes. Keep grain and vignette behind the HUD.

Use Y-up lathe meshes. Center the extruded knight across its thickness
and rotate its shape's forward axis toward the opponent.
