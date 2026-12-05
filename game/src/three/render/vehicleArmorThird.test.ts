import { describe, it } from 'vitest';
import { CHASSIS } from '../../data/chassis';
import { ACCESSORY_HALVES, accessoriesClearPlates, reportedLoadoutClearsPlates, armorModelsAreThin, lowNosesCarryRamsLow, ramsAreBacked, armorSitsOnBody, looseItemsStayOutOfArmor } from './vehicleArmorChecks';

const CHASSIS_IDS = Object.keys(CHASSIS).filter((_, at) => at % 3 === 2);

describe('mounted armor', () => {
  it.each(CHASSIS_IDS)('%s: every armor part sits with its inner face no deeper than the body face minus the inset, touching the real body', armorSitsOnBody);

  it.each(CHASSIS_IDS.flatMap((id) => ACCESSORY_HALVES.map((half) => [id, half] as const)))('%s: an accessory over plates stands in front of them, touching, with no plate inside it, half %s', accessoriesClearPlates);

  it.each(['convertible', 'lincoln', 'scout'])('%s: a ram stands within a quarter meter of the lowest body edge in its span', lowNosesCarryRamsLow);

  it.each(Object.keys(CHASSIS))('%s: a ram has body behind its foot', ramsAreBacked);

  it.each(CHASSIS_IDS)('%s: no loose part or good reaches into armor by more than the inset plus its own overhang past the body', looseItemsStayOutOfArmor);

  it('a plow ram over scrap panels and a cage section on the scout, as report 195 mounted it, stands in front of both', reportedLoadoutClearsPlates);

  it('has every armor model thin along its local x axis', armorModelsAreThin);
});
