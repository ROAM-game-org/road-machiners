# Combat

Weapons and armor are in [items.md](items.md). This page says how they work together. The owner code is `src/sim/timed-combat.ts` for firing schedules and flights, `src/sim/combat.ts` for aim and hostility, `src/sim/armor.ts` for rounds through the part grid, `src/sim/crash-contact.ts` for crashes and `src/sim/defeat.ts` for knockouts.

## The turn

Both sides move and fire on one clock. Each gun has fixed attempts spread across the turn. Shotgun pellets share one attempt time.

Each attempt checks load, range, arc and cover at its scheduled time. A blocked attempt is lost. It is never packed into a later firing window. The first successful attempt spends one round of the weapon's `magazine` and starts its `cooldown`, so a cooldown of 1 fires every turn. An empty weapon works `reload` turns without firing, then fires again with a full magazine. A weapon that holds fire and is not cooling down also works its reload, and firing resets that progress. Every value in the tables is multiplied by `RULES.weaponDamage` for rounds and `RULES.crashDamage` for crashes.

Projectiles travel at the speed registered in `src/data/weapons.ts`. They can cross turn boundaries and survive save loads. Damage, splash, part failures and defeat happen at impact.

## Aim and spread

Every gun in a timed fight aims where the target will be when the round arrives, not where it stands: `leadPoint()` in `src/sim/combat.ts` solves the exact intercept of the target's course and the round's speed, and it draws no random numbers. A target that stands still is aimed at where it stands. The lead error below still scatters the round by how much the target's course bends or changes speed in flight, so the shown hit chance holds against a moving truck.

Each round gets an angular error with a spread. It adds up from the gun's own spread, reduced by the shooter's gunnery skill, a lead error of `RULES.leadError` times the target's crossing speed over the round's speed, `RULES.shake` per m/s of the shooter's own speed times the gun's shake, and the gun's recoil over the truck mass in tonnes. Range adds spread by `RULES.rangeFalloff` for the weapon's tier: a lower tier scatters more at full range. A target slower than `RULES.stillSpeed` stands still, and its spread shrinks to `RULES.stillSpread` of the full one. The hit chance stays between `RULES.minHit` and `RULES.maxHit`. A round that lands is a critical hit with chance `RULES.critChance`, which multiplies damage by `RULES.critDamage` and penetration by `RULES.critPen`.

## Penetration through the grid

A round enters a lane of the struck side and walks through the part grid. Every cell it passes costs `RULES.cellPen` penetration for the frame and bulk in the way, and each part in the cell stops its `armor`, or its blast armor for blast rounds. A part takes damage while it stops the round, and a round with penetration left goes on to the next cell. `src/sim/armor.ts` owns the walk.

## Blast and splash

A weapon with a splash radius hurts the lanes near a miss with its splash damage and splash penetration. Splash always counts as blast.

Hits push trucks. A struck truck gets `round.damage` times `RULES.hitPush.kinetic` in newton-seconds along the flight, or times `RULES.hitPush.blast` with an upward share of `RULES.hitPush.lift` for a round that digs craters. Trucks in the burst get the blast push scaled by their reach, away from the burst. `src/sim/hit-push.ts` owns the rule.

## Crashes

A crash gives each truck `RULES.ramDamage` times the impact squared, scaled by the other body's share of both masses, spread over the lanes of the struck side. Bumps slower than `RULES.collisionMinImpact` deal nothing. A crash into an obstacle faster than `RULES.hardCrashSpeed` hits harder by the square of the speed ratio. Crash damage has penetration `RULES.crashPen` per lane. Falls and landings use `RULES.groundCrash` and `RULES.landingDamage`. Rams multiply the damage a truck deals from their side.

## Knockouts and death

A broken cab knocks out the player and NPCs alike. A knockout ends after at most `RULES.knockoutMaxTurns` turns. An NPC whose cab breaks dies into a wreck with chance `RULES.npcDeathChance`. A cab below half of its max HP may knock its driver out before it breaks, with a chance from the turn's cab damage and how deep the cab sits in that band, set by `RULES.cabKnock` and rolled in `src/sim/cab-knock.ts`. A cab knock never kills an NPC, and the player takes none at `RULES.cabKnock.playerHealth` health or more. Broken core parts get back `RULES.defeatPatch` of their max HP when a driver wakes.

## Lawmen

Patrols of the Bowl Farmers and the Nose Army are hostile to raiders. `reportIncident()` in `src/sim/relations.ts` sets every lawman in sight on whoever fires the first shot at a neutral NPC or starts robbing one. See [npcs.md](npcs.md).

## Numbers

<!-- wiki:numbers -->
| path | value |
| --- | --- |
| `RULES.weaponDamage` | 1.60875 |
| `RULES.crashDamage` | 1.125 |
| `RULES.leadError` | 4.5 |
| `RULES.shake` | 0.002 |
| `RULES.rangeFalloff` | {"1":3,"2":2,"3":1} |
| `RULES.stillSpeed` | 0.1 |
| `RULES.stillSpread` | 0.6 |
| `RULES.minHit` | 0.05 |
| `RULES.maxHit` | 0.95 |
| `RULES.critChance` | 0.04 |
| `RULES.critDamage` | 2 |
| `RULES.critPen` | 2 |
| `RULES.cellPen` | 0.5 |
| `RULES.hitPush.kinetic` | 90 |
| `RULES.hitPush.blast` | 150 |
| `RULES.hitPush.lift` | 0.25 |
| `RULES.ramDamage` | 2.5 |
| `RULES.collisionMinImpact` | 1.5 |
| `RULES.hardCrashSpeed` | 4 |
| `RULES.crashPen` | 4 |
| `RULES.groundCrash` | 1.5 |
| `RULES.landingDamage` | 0.125 |
| `RULES.knockoutMaxTurns` | 30 |
| `RULES.npcDeathChance` | 0.05 |
| `RULES.cabKnock` | {"below":0.5,"hazard":0.75,"playerHealth":75} |
| `RULES.cabKnock.playerHealth` | 75 |
| `RULES.defeatPatch` | 0.25 |
<!-- /wiki:numbers -->
