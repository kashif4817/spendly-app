/**
 * Uploads what is still waiting after the app has been left.
 *
 * Everything else in sync/ runs only while the app is open. This asks Android
 * to start the app without its screens, once the phone has a connection, and
 * send the outbox.
 *
 *   • It is asked for only when something is waiting, and withdrawn as soon as
 *     nothing is. An idle Spendly never wakes the phone.
 *   • Android decides when: no sooner than 15 minutes after the app is left,
 *     only with a connection, and later when it is saving battery.
 *   • The packages behind it are native and first ship in the APK after 1.1.2.
 *     This file also reaches 1.1.2 over the air, where importing them would
 *     crash the app, so they are loaded only when the build has them.
 *
 * index.js imports this file. Android starts the app without rendering a
 * screen, so app/_layout.tsx and everything under it never loads.
 */

import { requireOptionalNativeModule } from 'expo';
import { AppState } from 'react-native';

const TASK = 'spendly-upload';
const INTERVAL_MINUTES = 15;

type Packages = {
  tasks: typeof import('expo-task-manager');
  jobs: typeof import('expo-background-task');
};

function loadPackages(): Packages | null {
  const inThisBuild =
    requireOptionalNativeModule('ExpoTaskManager') &&
    requireOptionalNativeModule('ExpoBackgroundTask');
  if (!inThisBuild) return null;
  /* eslint-disable @typescript-eslint/no-require-imports -- an import would run in every build */
  return { tasks: require('expo-task-manager'), jobs: require('expo-background-task') };
  /* eslint-enable @typescript-eslint/no-require-imports */
}

const packages = loadPackages();

const appIsOpen = () => AppState.currentState === 'active';

/** Send the outbox. Resolves with whether to try again before the app is opened. */
async function uploadWaiting(): Promise<boolean> {
  if (appIsOpen()) return true;

  const { getLocalUserId, outboxCount } = await import('@/db');
  if (outboxCount() === 0) return false;

  const { supabase } = await import('@/lib/supabase');
  const { data, error } = await supabase.auth.getSession();
  if (error) return true; // the session couldn't be refreshed just now
  const user = data.session?.user;
  // Signed out, or the rows here belong to another account.
  if (!user || user.id !== getLocalUserId()) return false;

  const { runBackgroundUpload } = await import('@/sync/engine');
  return runBackgroundUpload(user.id, appIsOpen);
}

if (packages) {
  const { tasks, jobs } = packages;
  tasks.defineTask(TASK, async () => {
    const tryAgain = await uploadWaiting().catch(() => true);
    if (!tryAgain) await jobs.unregisterTaskAsync(TASK).catch(() => {});
    return jobs.BackgroundTaskResult.Success;
  });
}

/** Called as the app is left: ask for an upload if anything is waiting, or call it off. */
export function scheduleBackgroundUpload(waiting: boolean): void {
  if (!packages) return;
  const { jobs } = packages;
  const change = waiting
    ? jobs.registerTaskAsync(TASK, { minimumInterval: INTERVAL_MINUTES })
    : jobs.unregisterTaskAsync(TASK);
  change.catch(() => {}); // best-effort: opening the app still syncs
}
