export type RoadClassId = 'highway' | 'road';

export type RoadClass = {
  lanes: number;
  laneWidth: number;
  shoulder: number;
  stoneBand: number;
};

export const ROAD_CLASSES: Record<RoadClassId, RoadClass> = {
  highway: { lanes: 4, laneWidth: 2, shoulder: 1, stoneBand: 2.3 },
  road: { lanes: 2, laneWidth: 2, shoulder: 1, stoneBand: 2.3 },
};

export const DRAWN_SHARE = 0.9;

export function roadClassWidth(id: RoadClassId): number {
  const c = ROAD_CLASSES[id];
  return c.lanes * c.laneWidth + 2 * c.shoulder;
}

export function roadClassHalf(id: RoadClassId): number {
  return roadClassWidth(id) / 2;
}

export function laneOffsets(id: RoadClassId): number[] {
  const c = ROAD_CLASSES[id];
  return Array.from({ length: c.lanes }, (_, i) => (i - (c.lanes - 1) / 2) * c.laneWidth);
}

export const ROAD_CLASS_MAX_HALF = Math.max(...(Object.keys(ROAD_CLASSES) as RoadClassId[]).map(roadClassHalf));

export const ROAD_CLASS_MAX_SHOULDER = Math.max(...(Object.keys(ROAD_CLASSES) as RoadClassId[]).map((id) => ROAD_CLASSES[id].shoulder));
