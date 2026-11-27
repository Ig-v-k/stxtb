import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useColorScheme } from 'react-native';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { OnlineLookupProvider } from '@/hooks/use-online-lookup';
import { SessionReportsProvider } from '@/hooks/use-session-reports';
import { LocalizationProvider } from '@/i18n/provider';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <LocalizationProvider>
      <SessionReportsProvider>
        <OnlineLookupProvider>
          <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
            <AnimatedSplashOverlay />
            <Stack screenOptions={{ headerShown: false }}>
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="settings" />
            </Stack>
          </ThemeProvider>
        </OnlineLookupProvider>
      </SessionReportsProvider>
    </LocalizationProvider>
  );
}
