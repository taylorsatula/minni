# TRADEWIND

A sailing game where the sea, the wind and the sails are simulated rather than authored,
drawn in a low-poly toon style.

```
npm install
npm run dev      # http://localhost:5173
npm run build    # static build in dist/
```

Query parameters: `?wind=7.5` (wind aloft, m/s), `?x=4300&z=4500&hdg=-90` (start position and heading).

## Controls

| Key | Action |
| --- | --- |
| A / D | tiller (bow to port / starboard) |
| W / S | trim / ease the mainsheet |
| E / Q | trim / ease the jib sheet |
| T | auto-trim (works the sheets by the telltales) |
| C | camera: chase, helm, wide |
| drag, wheel | look around, zoom |
| M | music on/off |
| H | hide the key help |

The crew hikes out and tends the jib sheets through tacks automatically. Read the
telltales panel: a lifting windward streamer means trim in, a stalled leeward one means ease.

## What is simulated (src/sim)

- **Waves** (`spectrum.ts`, `ocean.ts`): a directional wave spectrum grown by the wind
  (Janssen input, four-wave interactions, whitecapping), synthesized into the surface by FFT.
  The sea state follows the wind over the surrounding few kilometres.
- **Wind** (`atmosphere.ts`): a 2D surface-layer flow over the archipelago with gust cells,
  island lee and corner acceleration, Coriolis, sea roughness from the waves, log-law profile.
- **Hull** (`hull.ts`): the low-poly hull mesh is the mesh the water pressure is integrated over
  (hydrostatics, dynamic pressure, friction); keel and rudder are lifting surfaces (`foil.ts`).
- **Wake** (`wake.ts`): the hull's pressure footprint makes waves on a linear free surface,
  which is where wave resistance comes from.
- **Sails** (`sail.ts`): cloth (XPBD) cut with camber, with a vortex-lattice solve over the
  actual deformed shape of both sails each 1/30 s; battened main, sheeted jib, boom on a sheet.

Approximations worth knowing: the wake is linear theory, so the boat meets a hard wave-making
limit near 6 kn instead of a softer real hump; separated flow on the sails is an empirical blend;
waves are attenuated in shallow water for drawing but not refracted.

## Tests

`npx tsx test/<name>.ts` — spectrum growth, surface synthesis, atmosphere, hull statics, float,
tow, vortex lattice, polar (`sail_run.ts <TWA> <TWS m/s> <secs>`), tack.
