import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert } from 'react-native';
import { signOut } from '@/lib/auth';

export function useLogout() {
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  async function logout() {
    setLoggingOut(true);
    try {
      await signOut();
      router.replace('/(auth)/sign-in');
    } catch {
      Alert.alert('Could not log out', 'Please check your connection and try again.');
    } finally {
      setLoggingOut(false);
    }
  }

  function confirmLogout() {
    Alert.alert('Log out of 4M Padel?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Log out', onPress: () => void logout() },
    ]);
  }

  return { confirmLogout, loggingOut };
}
