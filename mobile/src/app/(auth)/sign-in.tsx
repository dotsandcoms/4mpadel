import { trackEvent } from '@/lib/analytics';
import { Image } from 'expo-image';
import { SymbolView } from 'expo-symbols';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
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
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ExpandReveal } from '@/components/expand-reveal';
import { FadeUp } from '@/components/fade-up';
import { LiquidField } from '@/components/liquid-field';
import { ObserveReady } from '@/components/observe-ready';
import { PressableScale } from '@/components/pressable-scale';
import { Toast, type ToastKind } from '@/components/toast';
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
const SOCIAL_H = CONTROL_H;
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
  const pendingPasswordFocus = useRef(false);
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
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [emailTouched, setEmailTouched] = useState(false);
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [confirmTouched, setConfirmTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [emailOpen, setEmailOpen] = useState(intent === 'existing-profile');
  const [appleReady, setAppleReady] = useState(false);
  const [toast, setToast] = useState<{ id: number; message: string; kind: ToastKind } | null>(
    null
  );
  const toastSeq = useRef(0);
  const dismissToast = useCallback(() => setToast(null), []);

  function flash(message: string, kind: ToastKind = 'error') {
    toastSeq.current += 1;
    setToast({ id: toastSeq.current, message, kind });
  }

  useEffect(() => {
    isAppleAvailable().then(setAppleReady);
  }, []);

  useEffect(() => {
    if (intent === 'existing-profile') {
      setMode('signin');
      setEmailOpen(true);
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
        flash(confirmMsg, 'success');
        setMode('signin');
        return;
      }
      router.replace(await destinationAfterAuth(data.session));
    } catch (e: any) {
      if (e instanceof AuthCancelled) return;
      void trackEvent('action_error', { feature: 'authentication' });
      hapticError();
      if (kind === 'email' && mode === 'signin' && isInvalidCredentials(e)) {
        const msg = 'Email or password is incorrect. Try again or reset your password.';
        setPasswordError(msg);
        flash(msg);
        passwordRef.current?.focus();
        return;
      }
      if (kind === 'email' && mode === 'signup' && isSignupPasswordError(e)) {
        if (submittedPasswordRevision !== passwordRevision.current) return;
        setPasswordError(signupPasswordError(e));
        setToast(null);
        passwordRef.current?.focus();
        return;
      }
      if (kind === 'email' && isAlreadyRegistered(e)) {
        const msg = 'That email already has an account. Try signing in instead.';
        setEmailError(msg);
        flash(msg);
        emailRef.current?.focus();
        return;
      }
      const msg = friendlyError(e, kind === 'email' ? mode : 'signin');
      setError(msg);
      flash(msg);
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
    confirmError ??
    ((confirmTouched || attempted) && mode === 'signup' && !confirmValid
      ? confirmIssue
      : null);

  function revealPassword() {
    setEmailOpen(true);
  }

  function revealAndFocusPassword() {
    if (emailOpen) {
      passwordRef.current?.focus();
      return;
    }
    pendingPasswordFocus.current = true;
    setEmailOpen(true);
  }

  function confirmApplePrivateRelay() {
    return new Promise<boolean>((resolve) => {
      Alert.alert(
        'Already have a 4M Padel profile?',
        'Sign in the way you usually do, then link Apple in Account & settings.',
        [
          { text: 'Use my existing account', style: 'cancel', onPress: () => {
            setMode('signin');
            setEmailOpen(true);
            resolve(false);
          } },
          { text: "I'm new to 4M Padel", onPress: () => resolve(true) },
        ]
      );
    });
  }

  useEffect(() => {
    if (!emailOpen || !pendingPasswordFocus.current) return;
    pendingPasswordFocus.current = false;
    const id = requestAnimationFrame(() => {
      passwordRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [emailOpen]);

  function submitEmail() {
    setAttempted(true);
    setError(null);

    if (!emailOpen) {
      revealPassword();
      emailRef.current?.focus();
      return;
    }

    if (!emailValid) {
      flash('Enter a valid email address.');
      emailRef.current?.focus();
      return;
    }
    if (mode === 'signup' && passwordIssues.length > 0) {
      flash(`Password still needs ${listAnd(passwordIssues)}.`);
      passwordRef.current?.focus();
      return;
    }
    if (mode === 'signin' && password.length === 0) {
      flash('Enter your password.');
      passwordRef.current?.focus();
      return;
    }
    if (!confirmValid) {
      flash(confirmIssue);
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
      const msg = 'Enter a valid email address.';
      flash(msg);
      emailRef.current?.focus();
      return;
    }
    resetLock.current = true;
    setResetting(true);
    try {
      await sendPasswordReset(email);
      const msg = 'If an account uses this email, a reset link is on its way. Open it on this device.';
      setNotice(msg);
      flash(msg, 'success');
    } catch (e: any) {
      const msg = friendlyError(e);
      setError(msg);
      flash(msg);
    } finally {
      resetLock.current = false;
      setResetting(false);
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={0}
      className="flex-1 bg-court-page"
      style={{ flex: 1, backgroundColor: brand.page, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      <ObserveReady />
      <ScrollView
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: 12,
          paddingHorizontal: 28,
          paddingBottom: 20,
        }}>
        <FadeUp>
          <View className="items-start self-start py-2">
            <Image
              source={require('@/assets/images/4m-logo.png')}
              style={{ width: 68, height: 51 }}
              tintColor={brand.premium}
              contentFit="contain"
              accessibilityLabel="4M Padel"
            />
          </View>
        </FadeUp>

        <FadeUp delay={80}>
          <Text
            accessibilityRole="header"
            className="mb-2 mt-8 font-extrabold text-court-ink"
            style={{ fontSize: 28, lineHeight: 33 }}>
            {mode === 'signin' ? 'Welcome back' : 'Create your account'}
          </Text>
          <Text className="mb-7 text-court-muted" style={{ fontSize: 16, lineHeight: 24 }}>
            {mode === 'signin'
              ? 'Sign in to enter tournaments and follow the game.'
              : 'Join 4M Padel to compete locally and follow players around the world.'}
          </Text>
        </FadeUp>

        <FadeUp delay={200}>
          {appleReady ? (
            <FocusRing>
              <PressableScale
                onPress={() => run('apple', () => signInWithApple(confirmApplePrivateRelay))}
                disabled={!!busy}
                accessibilityRole="button"
                accessibilityState={{ busy: busy === 'apple', disabled: !!busy }}
                accessibilityLabel="Continue with Apple"
                className="flex-row items-center justify-center bg-black"
                style={{ height: SOCIAL_H, borderRadius: CONTROL_R }}>
                <View className="absolute left-4 h-11 w-11 items-center justify-center" accessible={false}>
                  {busy === 'apple' ? <ActivityIndicator color="#FFFFFF" /> : (
                    <SymbolView name="apple.logo" size={18} tintColor="#FFFFFF" />
                  )}
                </View>
                <Text className="text-[14px] font-semibold text-white">Continue with Apple</Text>
              </PressableScale>
            </FocusRing>
          ) : null}

          <FocusRing>
            <PressableScale
              onPress={() => run('google', signInWithGoogle)}
              disabled={!!busy}
              accessibilityRole="button"
              accessibilityState={{ busy: busy === 'google' }}
              accessibilityLabel="Continue with Google"
              className="flex-row items-center justify-center border border-court-edge bg-court-elevated"
              style={{ height: SOCIAL_H, borderRadius: CONTROL_R }}>
              <View className="absolute left-4 h-11 w-11 items-center justify-center">
                {busy === 'google' ? (
                  <ActivityIndicator color={brand.premium} />
                ) : (
                  <Image
                    source={require('@/assets/images/google-g.png')}
                    style={{ width: 16, height: 16 }}
                    contentFit="contain"
                    accessible={false}
                  />
                )}
              </View>
              <Text className="text-[14px] font-semibold text-court-ink">Continue with Google</Text>
            </PressableScale>
          </FocusRing>

          <View className="mb-6 mt-1 flex-row items-center">
            <View className="h-px flex-1 bg-court-edge" />
            <Text className="px-3 text-[12px] text-court-muted">or continue with email</Text>
            <View className="h-px flex-1 bg-court-edge" />
          </View>

          <LiquidField
            ref={emailRef}
            label="Email address"
            icon="envelope.fill"
            value={email}
            error={shownEmailError ?? undefined}
            invalid={!!shownEmailError}
            valid={emailValid}
            onFocus={revealPassword}
            onBlur={() => setEmailTouched(true)}
            onChangeText={(v) => {
              setEmail(v);
              if (v.length > 0) revealPassword();
              if (emailError) setEmailError(null);
            }}
            placeholder="name@email.com"
            keyboardType="email-address"
            inputMode="email"
            autoComplete="email"
            textContentType="emailAddress"
            autoCapitalize="none"
            returnKeyType="next"
            onSubmitEditing={revealAndFocusPassword}
          />
          <ExpandReveal open={emailOpen}>
            <LiquidField
              ref={passwordRef}
              label="Password"
              icon="lock.fill"
              value={password}
              error={shownPasswordError ?? undefined}
              invalid={!!shownPasswordError}
              valid={mode === 'signin' ? passwordValid && !shownPasswordError : undefined}
              onBlur={() => setPasswordTouched(true)}
              onChangeText={(v) => {
                if (v === password) return;
                passwordRevision.current++;
                setPassword(v);
                setPasswordError(null);
              }}
              placeholder="********"
              keyboardType="visible-password"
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
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Forgot password?"
                    disabled={resetting || !!busy}
                    accessibilityState={{ disabled: resetting || !!busy, busy: resetting }}
                    onPress={resetPassword}>
                    <Text className="text-[12px] font-medium text-court-muted">{resetting ? 'Sending link…' : 'Forgot password?'}</Text>
                  </Pressable>
                ) : null
              }
            />
            {mode === 'signup' && !shownPasswordError ? <PasswordRules password={password} /> : null}
            {mode === 'signup' ? (
              <LiquidField
                ref={confirmRef}
                label="Confirm password"
                icon="lock.fill"
                value={confirm}
                error={shownConfirmError ?? undefined}
                invalid={!!shownConfirmError}
                valid={confirmValid}
                onBlur={() => setConfirmTouched(true)}
                onChangeText={(v) => {
                  setConfirm(v);
                  if (confirmError) setConfirmError(null);
                }}
                secureTextEntry
                autoComplete="new-password"
                textContentType="newPassword"
                returnKeyType="go"
                onSubmitEditing={submitEmail}
              />
            ) : null}

            <View className="mt-5">
              <FocusRing flush>
                <EmailCta
                  busy={busy === 'email'}
                  signin={mode === 'signin'}
                  onPress={submitEmail}
                />
              </FocusRing>

              {mode === 'signup' ? (
                <View className="mt-3 items-center">
                  <Text className="text-center text-[13px] leading-5" style={{ color: brand.label }}>
                    By creating an account, you agree to the
                  </Text>
                  <View className="flex-row items-center">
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
          </ExpandReveal>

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
        </FadeUp>

        <View style={{ flexGrow: 1, minHeight: 24 }} />

        <FadeUp delay={280}>
          <Pressable
            className="min-h-11 items-center justify-center"
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={
              mode === 'signin' ? 'Create an account' : 'Sign in'
            }
            onPress={() => {
              passwordRevision.current++;
              setError(null);
              setNotice(null);
              setEmailError(null);
              setPasswordError(null);
              setConfirmError(null);
              setEmailTouched(false);
              setPasswordTouched(false);
              setConfirmTouched(false);
              setAttempted(false);
              setMode((m) => (m === 'signin' ? 'signup' : 'signin'));
            }}>
            <Text className="text-[14px] text-court-muted">
              {mode === 'signin' ? "Don't have an account? " : 'Already have an account? '}
              <Text className="font-semibold text-court-accent">
                {mode === 'signin' ? 'Create one' : 'Sign in'}
              </Text>
            </Text>
          </Pressable>
        </FadeUp>
        </ScrollView>

      <Toast
        key={toast?.id ?? 0}
        message={toast?.message ?? null}
        kind={toast?.kind}
        onDismiss={dismissToast}
      />
    </KeyboardAvoidingView>
  );
}

function EmailCta({
  busy,
  signin,
  onPress,
  onFocus,
  onBlur,
}: {
  busy: boolean;
  signin: boolean;
  onPress: () => void;
  onFocus?: (e: unknown) => void;
  onBlur?: (e: unknown) => void;
}) {
  const idle = signin ? 'Sign in' : 'Create account';
  const label = busy ? (signin ? 'Signing in…' : 'Creating account…') : idle;

  return (
    <PressableScale
      disabled={busy}
      onPress={onPress}
      onFocus={onFocus}
      onBlur={onBlur}
      accessibilityRole="button"
      accessibilityState={{ busy }}
      accessibilityLabel={label}
      style={{ height: CONTROL_H, borderRadius: CONTROL_R }}>
      <Animated.View
        style={[
          { backgroundColor: brand.messagingAction },
          {
            height: CONTROL_H,
            borderRadius: CONTROL_R,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            elevation: 0,
          },
        ]}>
        {busy ? <EmailCtaSpinner /> : null}
        <Text className="text-base font-bold" style={{ color: '#FFFFFF' }}>{label}</Text>
      </Animated.View>
    </PressableScale>
  );
}

function EmailCtaSpinner() {
  const spin = useSharedValue(0);

  useEffect(() => {
    spin.value = withRepeat(withTiming(1, { duration: 700, easing: Easing.linear }), -1, false);
  }, [spin]);

  const style = useAnimatedStyle(() => ({
    transform: [{ rotate: `${spin.value * 360}deg` }],
  }));

  return (
    <View
      accessibilityElementsHidden
      style={{
        width: 20,
        height: 20,
        marginRight: 10,
        borderRadius: 10,
        backgroundColor: 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <Animated.View
        style={[
          {
            width: 14,
            height: 14,
            borderRadius: 7,
            borderWidth: 2,
            borderColor: 'rgba(255,255,255,0.28)',
            borderTopColor: '#FFFFFF',
          },
          style,
        ]}
      />
    </View>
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
        marginBottom: flush ? 0 : 12,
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
            style={[{ height: 3, borderRadius: 2, backgroundColor: brand.padel }, bar]}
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
