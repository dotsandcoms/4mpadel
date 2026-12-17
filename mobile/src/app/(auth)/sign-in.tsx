import { trackEvent } from '@/lib/analytics';
import { Image } from 'expo-image';
import { SymbolView } from 'expo-symbols';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Court, Mascot, sheet, Wordmark } from '@/components/mascot';
import { LiquidField } from '@/components/liquid-field';
import { ObserveReady } from '@/components/observe-ready';
import { PressableScale } from '@/components/pressable-scale';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import {
  AuthAlreadyRegistered,
  AuthCancelled,
  isAppleAvailable,
  sendPasswordReset,
  signInWithApple,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from '@/lib/auth';
import { hapticError, hapticSuccess } from '@/lib/haptics';
import { destinationAfterAuth } from '@/lib/profile';
import { openLegal } from '@/lib/legal';
import { supabase } from '@/lib/supabase';
import { lightBrand as brand, motion } from '@/theme/tokens';

type Mode = 'signin' | 'signup';

const CONTROL_H = 52;
const CONTROL_R = 14;
const RING = 2;

export default function SignInScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ intent?: string | string[] }>();
  const intent = Array.isArray(params.intent) ? params.intent[0] : params.intent;
  const emailRef = useRef<TextInput>(null);
  const passwordRef = useRef<TextInput>(null);
  const confirmRef = useRef<TextInput>(null);
  const passwordRevision = useRef(0);

  const [mode, setMode] = useState<Mode>(intent === 'signup' ? 'signup' : 'signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState<null | 'apple' | 'google' | 'email'>(null);
  const resetLock = useRef(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [emailTouched, setEmailTouched] = useState(false);
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [confirmTouched, setConfirmTouched] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [appleReady, setAppleReady] = useState(false);

  useEffect(() => {
    isAppleAvailable().then(setAppleReady);
  }, []);

  useEffect(() => {
    if (intent === 'existing-profile') {
      setMode('signin');
    }
  }, [intent]);

  /**
   * One handler for all three providers. A cancelled sheet is a normal user
   * action, not an error — it clears state silently rather than showing a
   * message, which would be noise.
   */
  async function run(kind: 'apple' | 'google' | 'email', fn: () => Promise<unknown>) {
    if (busy || resetLock.current) return;
    const submittedPasswordRevision = passwordRevision.current;
    setError(null);
    setNotice(null);
    setBusy(kind);
    try {
      await fn();
      hapticSuccess();
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        const confirmMsg = 'Confirm your email, then sign in to finish your player profile.';
        setNotice(confirmMsg);
        setConfirm('');
        setPassword('');
        setPasswordTouched(false);
        setAttempted(false);
        setMode('signin');
        return;
      }
      setAuthenticated(true);
      router.replace(await destinationAfterAuth(data.session));
    } catch (e: any) {
      setAuthenticated(false);
      if (e instanceof AuthCancelled) return;
      void trackEvent('action_error', { feature: 'authentication' });
      hapticError();
      if (kind === 'email' && mode === 'signin' && isInvalidCredentials(e)) {
        const msg = 'Email or password is incorrect. Try again or reset your password.';
        setPasswordError(msg);
        Keyboard.dismiss();
        return;
      }
      if (kind === 'email' && mode === 'signup' && isSignupPasswordError(e)) {
        if (submittedPasswordRevision !== passwordRevision.current) return;
        setPasswordError(signupPasswordError(e));
        passwordRef.current?.focus();
        return;
      }
      if (kind === 'email' && isAlreadyRegistered(e)) {
        const msg = 'That email already has an account. Try signing in instead.';
        setEmailError(msg);
        emailRef.current?.focus();
        return;
      }
      const msg = friendlyError(e, kind === 'email' ? mode : 'signin');
      setError(msg);
    } finally {
      setBusy(null);
    }
  }

  const emailValid = /^\S+@\S+\.\S+$/.test(email.trim());
  const passwordIssues = mode === 'signup' ? signupPasswordIssues(password) : [];
  const passwordValid = mode === 'signin' ? password.length >= 6 : passwordIssues.length === 0;
  const confirmValid = mode === 'signin' || (confirm.length > 0 && confirm === password);
  const confirmIssue = confirm ? 'Passwords do not match.' : 'Confirm your password.';

  const shownEmailError =
    emailError ??
    ((emailTouched || attempted) && !emailValid ? 'Enter a valid email address.' : null);
  const shownPasswordError =
    passwordError ??
    ((passwordTouched || attempted) && mode === 'signin' && password.length === 0
      ? 'Enter your password.'
      : null);
  const shownConfirmError =
    ((confirmTouched || attempted) && mode === 'signup' && !confirmValid
      ? confirmIssue
      : null);

  function confirmApplePrivateRelay() {
    return new Promise<boolean>((resolve) => {
      Alert.alert(
        'Already have a 4M Padel profile?',
        'Sign in the way you usually do, then link Apple in Account & settings.',
        [
          { text: 'Use my existing account', style: 'cancel', onPress: () => {
            setMode('signin');
            resolve(false);
          } },
          { text: "I'm new to 4M Padel", onPress: () => resolve(true) },
        ]
      );
    });
  }

  function submitEmail() {
    if (locked) return;
    setAttempted(true);
    setError(null);
    setNotice(null);

    if (!emailValid) {
      emailRef.current?.focus();
      return;
    }
    if (mode === 'signup' && passwordIssues.length > 0) {
      setPasswordError(`Password still needs ${listAnd(passwordIssues)}.`);
      passwordRef.current?.focus();
      return;
    }
    if (mode === 'signin' && password.length === 0) {
      passwordRef.current?.focus();
      return;
    }
    if (!confirmValid) {
      confirmRef.current?.focus();
      return;
    }

    run('email', () =>
      mode === 'signin' ? signInWithEmail(email, password) : signUpWithEmail(email, password)
    );
  }

  async function resetPassword() {
    if (resetLock.current || busy) return;
    setError(null);
    setNotice(null);
    if (!emailValid) {
      setEmailTouched(true);
      emailRef.current?.focus();
      return;
    }
    resetLock.current = true;
    setResetting(true);
    try {
      await sendPasswordReset(email);
      const msg = 'If an account uses this email, a reset link is on its way. Open it on this device.';
      setNotice(msg);
    } catch (e: any) {
      const msg = friendlyError(e);
      setError(msg);
    } finally {
      resetLock.current = false;
      setResetting(false);
    }
  }

  const locked = !!busy || resetting;
  const signin = mode === 'signin';
  const mascotSize = signin ? 150 : 114;
  const failed = error || shownEmailError || shownPasswordError || shownConfirmError ||
    (attempted && !signin && !passwordValid);

  function expression() {
    if (authenticated || notice) return 'cheer';
    if (locked || (passwordFocused && !attempted && !passwordError && !error)) return 'privacy';
    if (failed) return 'oops';
    if (emailValid) return 'cheer';
    return signin ? 'wave' : 'play';
  }

  function editing() {
    setError(null);
    setNotice(null);
    setAttempted(false);
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: brand.page, paddingLeft: insets.left, paddingRight: insets.right }}>
      <ObserveReady />
      <ScrollView
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ flexGrow: 1 }}>
        <View>
          <Court>
            <View style={{ paddingTop: insets.top + 6, paddingBottom: 34, alignItems: 'center' }}>
              <View style={{ position: 'absolute', left: 26, top: insets.top + 8 }}>
                <Wordmark />
              </View>
              <Mascot pose={expression()} size={mascotSize} />
              <Pressable
                onPress={() => router.push('/(auth)/onboarding?replay=1')}
                accessibilityLabel="Replay introduction"
                accessibilityRole="button"
                disabled={locked}
                style={{ position: 'absolute', right: 22, top: insets.top + 8, minHeight: 44, minWidth: 44, justifyContent: 'center' }}>
                <Text style={{ textAlign: 'right', color: brand.premium, fontSize: 15, fontWeight: '600' }}>Intro</Text>
              </Pressable>
            </View>
          </Court>
        </View>

        <View style={{ ...sheet, flexGrow: 1, paddingTop: 22, paddingHorizontal: 22, paddingBottom: insets.bottom + 8 }}>
          <View style={{ width: '100%', maxWidth: 440, alignSelf: 'center' }}>
            <Text
              accessibilityRole="header"
              accessibilityLiveRegion="polite"
              style={{ textAlign: 'center', fontSize: 32, lineHeight: 38, fontWeight: '800', color: brand.premium, letterSpacing: -1 }}>
              {signin ? 'Welcome back' : 'Create an account'}
            </Text>
            <Pressable
              className="min-h-11 items-center justify-center"
              disabled={locked}
              accessibilityState={{ disabled: locked }}
              accessibilityRole="button"
              accessibilityLabel={
                mode === 'signin' ? 'Sign up' : 'Sign in'
              }
              onPress={() => {
                passwordRevision.current++;
                setPasswordFocused(false);

                setConfirm('');
                setPassword('');
                setError(null);
                setNotice(null);
                setEmailError(null);
                setPasswordError(null);

                setEmailTouched(false);
                setPasswordTouched(false);
                setConfirmTouched(false);
                setAttempted(false);
                setMode((m) => (m === 'signin' ? 'signup' : 'signin'));
              }}>
              <Text className="text-center text-[15px] text-court-muted">
                {mode === 'signin' ? "New to 4M Padel? " : 'Already have an account? '}
                <Text className="font-bold text-court-accent">
                  {mode === 'signin' ? 'Sign up' : 'Sign in'}
                </Text>
              </Text>
            </Pressable>
            <View style={{ height: 10 }} />
            {notice ? (
              <View accessibilityLiveRegion="polite" className="mb-2 px-1">
                <Text className="text-[14px] leading-5 text-court-accent">{notice}</Text>
              </View>
            ) : null}
            {error ? (
              <View accessibilityRole="alert" accessibilityLiveRegion="assertive" className="mb-2 px-1">
                <Text className="text-[14px] leading-5 text-court-danger">{error}</Text>
              </View>
            ) : null}
            <LiquidField
              ref={emailRef}
              label="Email address"
              icon="envelope.fill"
              value={email}
              error={shownEmailError ?? undefined}
              invalid={!!shownEmailError}
              valid={emailValid}
              onBlur={() => setEmailTouched(true)}
              onChangeText={(v) => {
                editing();
                if (signin) setPasswordError(null);
                setEmail(v);
                if (emailError) setEmailError(null);
              }}
              placeholder="you@example.com"
              keyboardType="email-address"
              inputMode="email"
              autoComplete="email"
              textContentType="emailAddress"
              autoCapitalize="none"
              returnKeyType="next"
              onSubmitEditing={() => passwordRef.current?.focus()}
            />
            <LiquidField
              ref={passwordRef}
              label="Password"
              icon="lock.fill"
              value={password}
              error={shownPasswordError ?? undefined}
              invalid={!!shownPasswordError}
              valid={mode === 'signin' ? passwordValid && !shownPasswordError : undefined}
              onFocus={() => setPasswordFocused(true)}
              onBlur={() => {
                setPasswordFocused(false);
                setPasswordTouched(true);
              }}
              onChangeText={(v) => {
                if (v === password) return;
                passwordRevision.current++;
                editing();
                setPassword(v);
                setPasswordError(null);
              }}
              placeholder={mode === 'signin' ? 'Enter your password' : 'Choose a password'}
              inputMode="text"
              autoCapitalize="none"
              secureTextEntry
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              textContentType={mode === 'signin' ? 'password' : 'newPassword'}
              returnKeyType={mode === 'signup' ? 'next' : 'go'}
              onSubmitEditing={() =>
                mode === 'signup' ? confirmRef.current?.focus() : submitEmail()
              }
              labelAccessory={
                mode === 'signin' ? (
                  <Pressable
                    className="min-h-11 justify-center pl-3"
                    accessibilityRole="button"
                    accessibilityLabel="Forgot password?"
                    disabled={resetting || !!busy}
                    accessibilityState={{ disabled: resetting || !!busy, busy: resetting }}
                    onPress={resetPassword}>
                    <Text className="text-[14px] font-semibold text-court-accent">{resetting ? 'Sending link…' : 'Forgot password?'}</Text>
                  </Pressable>
                ) : null
              }
            />
            {mode === 'signup' && !shownPasswordError ? <PasswordRules password={password} /> : null}
            {mode === 'signup' ? (
              <LiquidField
                ref={confirmRef}
                placeholder="Repeat your password"
                label="Confirm password"
                icon="lock.fill"
                value={confirm}
                error={shownConfirmError ?? undefined}
                invalid={!!shownConfirmError}
                valid={confirmValid}
                onFocus={() => setPasswordFocused(true)}
                onBlur={() => {
                  setPasswordFocused(false);
                  setConfirmTouched(true);
                }}
                onChangeText={(v) => {
                  editing();
                  setConfirm(v);
                }}
                secureTextEntry
                autoComplete="new-password"
                textContentType="newPassword"
                returnKeyType="go"
                onSubmitEditing={submitEmail}
              />
            ) : null}
            <View style={{ marginTop: 6 }}>
              <FocusRing flush>
                <EmailCta busy={busy === 'email'} locked={locked} signin={signin} onPress={submitEmail} />
              </FocusRing>
            </View>

            <View className="flex-row items-center" style={{ marginVertical: 16 }}>
              <View className="h-px flex-1 bg-court-edge" />
              <Text className="px-4 text-[14px] text-court-muted">or</Text>
              <View className="h-px flex-1 bg-court-edge" />
            </View>
            {appleReady ? (
              <FocusRing>
                <PressableScale
                  onPress={() => run('apple', () => signInWithApple(confirmApplePrivateRelay))}
                  disabled={locked}
                  accessibilityRole="button"
                  accessibilityState={{ busy: busy === 'apple', disabled: locked }}
                  accessibilityLabel="Continue with Apple"
                  className="flex-row items-center justify-center bg-black"
                  style={{ minHeight: CONTROL_H, borderRadius: CONTROL_R, paddingVertical: 12, paddingHorizontal: 16, gap: 10 }}>
                  <View className="items-center justify-center" accessible={false}>
                    {busy === 'apple' ? <ActivityIndicator color="#FFFFFF" /> : (
                      <SymbolView name="apple.logo" size={21} tintColor="#FFFFFF" />
                    )}
                  </View>
                  <Text className="shrink text-center text-[16px] font-semibold text-white">Continue with Apple</Text>
                </PressableScale>
              </FocusRing>
            ) : null}

            <FocusRing>
              <PressableScale
                onPress={() => run('google', signInWithGoogle)}
                disabled={locked}
                accessibilityRole="button"
                accessibilityState={{ busy: busy === 'google', disabled: locked }}
                accessibilityLabel="Continue with Google"
                className="flex-row items-center justify-center border border-court-edge bg-court-elevated"
                style={{ minHeight: CONTROL_H, borderRadius: CONTROL_R, paddingVertical: 12, paddingHorizontal: 16, gap: 10 }}>
                <View className="items-center justify-center">
                  {busy === 'google' ? (
                    <ActivityIndicator color={brand.premium} />
                  ) : (
                    <Image
                      source={require('@/assets/images/google-g.png')}
                      style={{ width: 19, height: 19 }}
                      contentFit="contain"
                      accessible={false}
                    />
                  )}
                </View>
                <Text className="shrink text-center text-[16px] font-semibold text-court-ink">Continue with Google</Text>
              </PressableScale>
            </FocusRing>
            {mode === 'signup' ? (
              <View className="mt-1 items-center">
                <Text className="text-center text-[13px] leading-5" style={{ color: brand.label }}>
                  By creating an account, you agree to the
                </Text>
                <View className="flex-row flex-wrap items-center justify-center">
                  <Pressable
                    onPress={() => openLegal('terms')}
                    accessibilityRole="link"
                    accessibilityLabel="Terms"
                    className="min-h-11 justify-center px-1">
                    <Text className="text-[13px] font-semibold text-court-accent">Terms</Text>
                  </Pressable>
                  <Text className="text-[13px]" style={{ color: brand.label }}>
                    and
                  </Text>
                  <Pressable
                    onPress={() => openLegal('privacy')}
                    accessibilityRole="link"
                    accessibilityLabel="Privacy Policy"
                    className="min-h-11 justify-center px-1">
                    <Text className="text-[13px] font-semibold text-court-accent">Privacy Policy</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function EmailCta({
  busy,
  signin,
  locked,
  onPress,
  onFocus,
  onBlur,
}: {
  busy: boolean;
  signin: boolean;
  locked: boolean;
  onPress: () => void;
  onFocus?: (e: unknown) => void;
  onBlur?: (e: unknown) => void;
}) {
  const idle = signin ? 'Sign in' : 'Create account';
  const label = busy ? (signin ? 'Signing in…' : 'Creating account…') : idle;

  return (
    <PressableScale
      disabled={locked}
      onPress={onPress}
      onFocus={onFocus}
      onBlur={onBlur}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: locked }}
      accessibilityLabel={label}
      style={{
        minHeight: 56, borderRadius: 16, backgroundColor: brand.ice,
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', padding: 12,
      }}>
      {busy && <ActivityIndicator color={brand.premium} style={{ marginRight: 10 }} />}
      <Text className="text-center text-[17px] font-bold text-court-ink">{label}</Text>
    </PressableScale>
  );
}

function FocusRing({ children, flush }: { children: ReactNode; flush?: boolean }) {
  const [focused, setFocused] = useState(false);
  const child = isValidElement(children)
    ? cloneElement(children as ReactElement<{ onFocus?: Function; onBlur?: Function }>, {
        onFocus: (e: unknown) => {
          setFocused(true);
          (children as ReactElement<{ onFocus?: Function }>).props.onFocus?.(e);
        },
        onBlur: (e: unknown) => {
          setFocused(false);
          (children as ReactElement<{ onBlur?: Function }>).props.onBlur?.(e);
        },
      })
    : children;

  return (
    <View
      style={{
        marginBottom: flush ? 0 : 8,
        overflow: 'visible',
        borderWidth: RING,
        borderColor: focused ? brand.accent : 'transparent',
        borderRadius: CONTROL_R + RING,
      }}>
      {child}
    </View>
  );
}

/** Same rules as the website registration modal. */
const PASSWORD_RULES = [
  {
    id: 'len',
    label: '6+ characters',
    need: '6+ characters',
    hint: 'Use 6+ characters',
    test: (p: string) => p.length >= 6,
  },
  {
    id: 'upper',
    label: 'Uppercase',
    need: 'an uppercase letter',
    hint: 'Add an uppercase letter',
    test: (p: string) => /[A-Z]/.test(p),
  },
  {
    id: 'lower',
    label: 'Lowercase',
    need: 'a lowercase letter',
    hint: 'Add a lowercase letter',
    test: (p: string) => /[a-z]/.test(p),
  },
  {
    id: 'num',
    label: 'Number',
    need: 'a number',
    hint: 'Add a number',
    test: (p: string) => /[0-9]/.test(p),
  },
  {
    id: 'sym',
    label: 'Symbol',
    need: 'a symbol',
    hint: 'Add a symbol',
    test: (p: string) => /[@#$%^&*\-+=|<>?/,.'~]/.test(p),
  },
] as const;

function signupPasswordIssues(password: string): string[] {
  return PASSWORD_RULES.filter((rule) => !rule.test(password)).map((rule) => rule.need);
}

function listAnd(items: string[]): string {
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function PasswordRules({ password }: { password: string }) {
  const reduced = useReducedMotion();
  const metCount = PASSWORD_RULES.filter((rule) => rule.test(password)).length;
  const total = PASSWORD_RULES.length;
  const complete = metCount === total;
  const next = PASSWORD_RULES.find((rule) => !rule.test(password));
  const [expanded, setExpanded] = useState(!complete);

  useEffect(() => {
    setExpanded(!complete);
  }, [complete]);

  const fill = useSharedValue(metCount / total);
  useEffect(() => {
    fill.value = withTiming(metCount / total, {
      duration: reduced ? 1 : motion.duration.slow,
      easing: Easing.out(Easing.cubic),
    });
  }, [fill, metCount, reduced, total]);

  const bar = useAnimatedStyle(() => ({ width: `${fill.value * 100}%` }));

  const summary = complete
    ? 'Length and character checks passed'
    : `${metCount} of ${total} complete. ${next?.hint ?? ''}`;

  if (!password) {
    return <Text className="mb-3 px-1 text-[12px] leading-5 text-court-muted">Use 6+ characters with uppercase, lowercase, a number and a symbol.</Text>;
  }

  if (complete && !expanded) {
    return (
      <Pressable
        onPress={() => setExpanded(true)}
        accessibilityRole="button"
        accessibilityLabel={summary}
        accessibilityHint="Shows password requirements"
        className="mb-3 min-h-11 flex-row items-center px-1">
        <SymbolView
          name={{ ios: 'checkmark.circle.fill', android: 'check_circle', web: 'check_circle' }}
          size={16}
          tintColor={brand.accent}
          accessibilityElementsHidden
        />
        <Text className="ml-2 text-[13px] font-semibold" style={{ color: brand.accent }}>
          {summary}
        </Text>
      </Pressable>
    );
  }

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: total, now: metCount, text: summary }}
      className="mb-3 px-1">
      <View className="mb-2 flex-row items-baseline justify-between">
        <Pressable
          disabled={!complete}
          onPress={() => setExpanded(false)}
          accessibilityRole={complete ? 'button' : 'text'}
          accessibilityLabel="Requirements"
          accessibilityHint={complete ? 'Hides the checklist' : undefined}
          className="min-h-6 justify-center">
          <Text className="text-[13px] font-semibold text-court-ink">Requirements</Text>
        </Pressable>
        <Text className="text-[12px] font-semibold" style={{ color: complete ? brand.accent : brand.faint }}>
          {metCount} of {total} complete
        </Text>
      </View>

      <View className="mb-3 flex-row items-center">
        <View className="h-[3px] flex-1 overflow-hidden rounded-full" style={{ backgroundColor: brand.edge }}>
          <Animated.View
            style={[{ height: 3, borderRadius: 2, backgroundColor: brand.messagingAction }, bar]}
          />
        </View>
        {next ? (
          <Text className="ml-3 text-[12px] font-semibold" style={{ color: brand.muted }}>
            {next.hint}
          </Text>
        ) : null}
      </View>

      <View className="flex-row flex-wrap" style={{ rowGap: 8 }}>
        {PASSWORD_RULES.map((rule) => {
          const met = rule.test(password);
          return (
            <View
              key={rule.id}
              accessible={false}
              className="flex-row items-center"
              style={{ width: '50%', paddingRight: 8 }}>
              <SymbolView
                name={{
                  ios: met ? 'checkmark' : 'circle',
                  android: met ? 'check' : 'radio_button_unchecked',
                  web: met ? 'check' : 'radio_button_unchecked',
                }}
                size={14}
                tintColor={met ? brand.accent : brand.placeholder}
                accessibilityElementsHidden
              />
              <Text
                className="ml-2 text-[13px] leading-5"
                style={{ color: met ? brand.accent : brand.placeholder }}>
                {rule.label}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function isWeakPassword(e: any): boolean {
  const code = String(e?.code ?? '').toLowerCase();
  if (code === 'weak_password') return true;
  const msg = String(e?.message ?? e ?? '').toLowerCase();
  return (
    msg.includes('weak_password') ||
    msg.includes('weak password') ||
    msg.includes('too weak') ||
    msg.includes('pwned') ||
    msg.includes('leaked') ||
    msg.includes('easy to guess') ||
    msg.includes('not strong enough')
  );
}

function isSignupPasswordError(e: any): boolean {
  return isWeakPassword(e) || /password should be at least/i.test(String(e?.message ?? e ?? ''));
}

function signupPasswordError(e: { reasons?: string[]; message?: string }): string {
  const reasons = Array.isArray(e?.reasons) ? e.reasons : [];
  const message = String(e?.message ?? e ?? '');
  if (reasons.includes('pwned') || /pwned|leaked/i.test(message)) {
    return 'Choose a different password. This one has appeared in a data breach.';
  }
  const minimum = message.match(/at least (\d+) characters?\b/i)?.[1];
  if (minimum) return `Use at least ${minimum} characters.`;
  if (reasons.includes('characters')) {
    return 'Use uppercase and lowercase letters, a number and a symbol such as @ or #.';
  }
  return 'Choose a longer, unique password.';
}

function isInvalidCredentials(e: any): boolean {
  const msg = String(e?.message ?? e ?? '').toLowerCase();
  return msg.includes('invalid login credentials');
}

function isAlreadyRegistered(e: any): boolean {
  if (e instanceof AuthAlreadyRegistered) return true;
  const code = String(e?.code ?? '').toLowerCase();
  if (
    code === 'user_already_exists' ||
    code === 'email_exists' ||
    code === 'identity_already_exists'
  ) {
    return true;
  }
  const msg = String(e?.message ?? e ?? '').toLowerCase();
  return (
    msg.includes('already registered') ||
    msg.includes('user already') ||
    msg.includes('already been registered') ||
    msg.includes('database error saving new user')
  );
}

/**
 * Supabase error text is written for developers. Rewrite the ones users
 * actually hit so the screen says what went wrong and what to do about it.
 */
function friendlyError(e: any, intent: Mode = 'signin'): string {
  const msg = String(e?.message ?? e ?? '').toLowerCase();

  if (msg.includes('invalid login credentials')) {
    return 'Email or password is incorrect. Try again or reset your password.';
  }
  if (isAlreadyRegistered(e)) {
    return 'That email already has an account. Try signing in instead.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Confirm your email first — check your inbox for the link.';
  }
  if (isSignupPasswordError(e)) {
    return intent === 'signup' ? signupPasswordError(e) : 'Use at least 6 characters.';
  }
  if (msg.includes('network') || msg.includes('fetch')) {
    return intent === 'signup'
      ? 'Unable to create your account. Check your connection and try again.'
      : 'Unable to reach the server. Check your connection and try again.';
  }
  if (msg.includes('audience') || msg.includes('invalid_client')) {
    return intent === 'signup'
      ? 'Account creation is not configured correctly yet. Tell us and we will fix it.'
      : 'Sign-in is not configured correctly yet. Tell us and we will fix it.';
  }
  return intent === 'signup'
    ? 'Unable to create your account. Check your connection and try again.'
    : 'Unable to sign in. Check your connection and try again.';
}
