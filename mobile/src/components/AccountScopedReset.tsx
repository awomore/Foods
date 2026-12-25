import { useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { useTheme } from '../context/ThemeContext';

// The cart and a creator's brand colour are saved on the device, not on the
// account, and nothing emptied them on sign-out: the next person to sign in on
// the same phone saw the last account's cart bubble and its colours.
//
// This remembers which account last used the device. When that account signs
// out, or a different one signs in, the cart is emptied and the brand colour
// reset. Signing in from a guest session keeps the cart, so a guest who filled
// it and is asked to sign in at checkout doesn't lose it.
const OWNER_KEY = '@device_account_v1';

export function AccountScopedReset() {
  const { user, isLoading } = useAuth();
  const { isRestored, clear } = useCart();
  const { setBrandColor } = useTheme();
  const userId = user?.id ?? null;

  useEffect(() => {
    // Wait until both the session and the saved cart are back, or a cold start
    // looks like a sign-out and empties the cart of the person still signed in.
    if (isLoading || !isRestored) return;
    let cancelled = false;
    (async () => {
      const owner = await AsyncStorage.getItem(OWNER_KEY).catch(() => null);
      if (cancelled) return;
      if (owner && owner !== userId) {
        clear();
        setBrandColor(null);
      }
      if (userId) {
        if (owner !== userId) await AsyncStorage.setItem(OWNER_KEY, userId).catch(() => {});
      } else if (owner) {
        await AsyncStorage.removeItem(OWNER_KEY).catch(() => {});
      }
    })();
    return () => { cancelled = true; };
  }, [userId, isLoading, isRestored, clear, setBrandColor]);

  return null;
}
