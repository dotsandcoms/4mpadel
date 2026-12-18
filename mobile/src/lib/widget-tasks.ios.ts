import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import * as Notifications from 'expo-notifications';
import { AppState } from 'react-native';
import { supabase } from './supabase';
import { listenForWatchRefresh } from './companion';

const task = 'fourm-smart-widget-v1';
let running: Promise<void> | undefined;

// The app owns authentication. WidgetKit only reads the bounded presentation snapshot.
async function refresh() {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw error;
  const owner = session?.user;
  if (!owner?.email || owner.is_anonymous) return;
  const { refreshSchedule } = await import('./smart-schedule');
  await refreshSchedule(owner.id, owner.email);
}

function update() {
  return running ??= refresh().finally(() => { running = undefined; });
}

// WatchConnectivity may wake the app before any React screen has mounted.
listenForWatchRefresh(() => { void update().catch(() => {}); });

TaskManager.defineTask(task, async () => {
  try {
    await update();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

async function configure(enabled: boolean) {
  const registered = await TaskManager.isTaskRegisteredAsync(task);
  if (enabled && !registered) await BackgroundTask.registerTaskAsync(task, { minimumInterval: 15 });
  if (!enabled && registered) await BackgroundTask.unregisterTaskAsync(task);
}

export function watchWidgetRefresh() {
  let registration = Promise.resolve();
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (event !== 'INITIAL_SESSION' && event !== 'SIGNED_IN' && event !== 'SIGNED_OUT') return;
    registration = registration.then(() => configure(!!session?.user.email && !session.user.is_anonymous)).catch(() => {});
  });
  const wake = () => { void update().catch(() => {}); };
  const resume = AppState.addEventListener('change', state => { if (state === 'active') wake(); });
  const pushes = Notifications.addNotificationReceivedListener(notification => {
    const type = String(notification.request.content.data?.type ?? '');
    if (/match|draw|score|schedule|registration|payment|tournament/.test(type)) wake();
  });
  return () => { resume.remove(); pushes.remove(); data.subscription.unsubscribe(); };
}
