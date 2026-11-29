type Effect<T = void> = T | Promise<T>;

type Transition<Target extends string> = {
  prepare?(): Effect;
  running(): Effect<readonly Target[]>;
  stopPrevious(targets: readonly Target[]): Effect;
  backup(hasPrevious: boolean): Effect<string>;
  configure(): Effect;
  startCandidate(targets: readonly Target[]): Effect;
  commit(): Effect;
  stopCandidate(): Effect;
  restore(snapshot: string): Effect;
  resumePrevious(targets: readonly Target[]): Effect;
};

/** Run under the installation's operation lock. All values stay private until commit. */
export async function nativeTransition<Target extends string>(hasPrevious: boolean, steps: Transition<Target>) {
  await steps.prepare?.();
  const previous: readonly Target[] = hasPrevious ? await steps.running() : [];
  let snapshot: string | undefined;
  let mayHaveCandidateWriters = false;
  try {
    if (previous.length) await steps.stopPrevious(previous);
    snapshot = await steps.backup(hasPrevious);
    await steps.configure();
    if (previous.length) {
      mayHaveCandidateWriters = true; // startup may fail after it launches a writer
      await steps.startCandidate(previous);
    }
    await steps.commit();
  } catch (error) {
    try {
      // If this fails, deliberately do not restore or restart any previous writer.
      if (mayHaveCandidateWriters) await steps.stopCandidate();
      if (snapshot !== undefined) await steps.restore(snapshot);
      if (previous.length) await steps.resumePrevious(previous);
    } catch (restoration) {
      const message = error instanceof Error ? error.message : String(error);
      const failed = restoration instanceof Error ? restoration.message : String(restoration);
      throw new Error(`${message}; rollback failed: ${failed}${snapshot ? ` (backup: ${snapshot})` : ''}`, { cause: error });
    }
    throw error;
  }
}
