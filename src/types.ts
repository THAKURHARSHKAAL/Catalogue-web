export type Axis = 'x' | 'y' | 'z';
export type ExplodeMode = 'radial' | Axis;

/** One line in the parts list. The same part used several times is one row with several nodes. */
export interface Row {
  id: number;
  name: string;
  partNo: string;
  note: string;
  /** Node numbers inside the GLB file, one per piece. */
  nodes: number[];
  /** The nodes together are one piece, joined by staff. */
  glue?: boolean;
}

export const quantity = (r: Row) => (r.glue ? 1 : r.nodes.length);

export interface Assembly {
  id: string;
  title: string;
  modelId: string;
  aggregateId: string;
  /** Which axis of the file points to the sky. */
  up: Axis;
  explode: ExplodeMode;
  rows: Row[];
  updatedAt?: string;
}

/** A main group of a tractor, such as the engine or the front axle. */
export interface Aggregate { id: string; name: string }

export interface Tractor {
  id: string;
  name: string;
  note: string;
  /** Changes with every new photo; empty when there is none. */
  photo: string;
  aggregates: Aggregate[];
}

export interface Summary {
  id: string;
  title: string;
  modelId: string;
  aggregateId: string;
  parts: number;
  pieces: number;
}

export interface CatalogueData { models: Tractor[]; assemblies: Summary[] }

export interface Hit { assembly: string; title: string; where: string; row?: number; name?: string; partNo?: string }

export const USUAL_AGGREGATES = [
  'Engine', 'Clutch', 'Transmission', 'Rear axle', 'Front axle', 'Steering', 'Brakes',
  'Hydraulics', 'PTO', 'Electrical', 'Cab and body', 'Wheels',
];
