export type Observation = {
  hook: 'onScheduled' | 'onStart' | 'onSuccess' | 'onFailure';
  scheduleId: string;
};

const observed: Observation[] = [];

export function recordObservation(observation: Observation): void {
  observed.push(observation);
}

export function observationsFor(scheduleId: string): Observation[] {
  return observed.filter((o) => o.scheduleId === scheduleId);
}
