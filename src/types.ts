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
}

export interface Assembly {
  id: string;
  title: string;
  machine: string;
  system: string;
  /** Which axis of the file points to the sky. */
  up: Axis;
  explode: ExplodeMode;
  rows: Row[];
  updatedAt?: string;
}

export interface Summary {
  id: string;
  title: string;
  machine: string;
  system: string;
  updatedAt: string;
  pieces: number;
  parts: { id: number; name: string; partNo: string }[];
}

export const SYSTEMS = [
  'Engine', 'Fuel system', 'Cooling', 'Clutch', 'Transmission', 'Rear axle', 'Front axle',
  'Steering', 'Brakes', 'Hydraulics', 'PTO', 'Electrical', 'Cab and body', 'Wheels', 'Other',
];
