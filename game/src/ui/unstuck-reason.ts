import { t, type Msg } from '../text/msg';
import { unstuckBlock, type UnstuckBlock } from '../sim/unstuck';
import type { World } from '../sim/types';
import { actBlock } from '../sim/world';
import { playerVehicle } from '../sim/damage';
import { gaveUp } from '../sim/defeat';
import { TURN_PLAYING } from './dom';

const REASONS: Record<Exclude<UnstuckBlock, 'knockedOut'>, Msg> = {
  towed: t('actBlock.towed'),
  onRadio: t('actBlock.onRadio'),
  gatesShut: t('refusal.gatesShut'),
  combat: t('unstuck.combat'),
  towing: t('unstuck.towing'),
  harpoon: t('unstuck.harpoon'),
};

export function unstuckReason(world: World, inScene: boolean): Msg | null {
  if (inScene) return t('look.inScene');
  const block = unstuckBlock(world);
  if (block === null) return null;
  return block === 'knockedOut' ? playerDownWords(world) : REASONS[block];
}

export function playerDownWords(w: World): Msg {
  return gaveUp(playerVehicle(w)) ? t('npc.gaveUp') : t('actBlock.knockedOut');
}

export function lookReason(w: World): Msg | null {
  if (w.player.quests.live !== null) return t('look.inScene');
  return actBlock(w) === 'knockedOut' ? playerDownWords(w) : null;
}

export function lookOverReason(w: World, lookingOver: boolean): Msg | null {
  return lookReason(w) ?? (lookingOver ? t('look.lookOver') : null);
}

export function lookOrTurnReason(w: World, playing: boolean, lookingOver: boolean): Msg | null {
  return lookOverReason(w, lookingOver) ?? (playing ? TURN_PLAYING : null);
}
