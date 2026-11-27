import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LocaleSwitcher } from '@/components/locale-switcher';
import { Collapsible } from '@/components/ui/collapsible';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { formatNumber, interpolate } from '@/i18n/formatters';
import { useLocalization } from '@/i18n/provider';
import { useOnlineLookup } from '@/hooks/use-online-lookup';

export default function SettingsScreen() {
  const { locale, messages } = useLocalization();
  const online = useOnlineLookup();
  const lookedUp = Object.keys(online.instruments).length;

  return (
    <ThemedView style={styles.screen}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={messages.common.back}
            hitSlop={8}
            onPress={() => router.back()}
            style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}>
            <ThemedText style={styles.backIcon}>‹</ThemedText>
          </Pressable>
          <ThemedText type="title" style={styles.title}>
            {messages.settings.title}
          </ThemedText>
          <View style={styles.settingRow}>
            <View style={styles.settingDescription}>
              <ThemedText type="smallBold">
                {messages.settings.languageTitle}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {messages.settings.languageDescription}
              </ThemedText>
            </View>
            <LocaleSwitcher />
          </View>

          <View style={styles.section}>
            <ThemedText type="smallBold" themeColor="textSecondary" style={styles.sectionTitle}>
              {messages.settings.onlineTitle}
            </ThemedText>
            <View style={styles.settingDescription}>
              <ThemedText type="smallBold">{messages.settings.marketDataTitle}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {messages.settings.marketDataDescription}
              </ThemedText>
            </View>
            <View style={styles.settingRow}>
              <View style={styles.settingDescription}>
                <ThemedText type="smallBold">{messages.settings.onlineLookupTitle}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {messages.settings.onlineLookupDescription}
                </ThemedText>
              </View>
              <Switch
                accessibilityLabel={messages.settings.onlineLookupTitle}
                value={online.enabled}
                onValueChange={online.setEnabled}
              />
            </View>
            <ThemedText type="small">{messages.settings.onlineLookupSent}</ThemedText>
            <ThemedText type="small">{messages.settings.onlineLookupProviders}</ThemedText>
            {(online.loading || lookedUp > 0) && (
              <ThemedText type="small" themeColor="textSecondary">
                {online.loading
                  ? messages.settings.onlineLookupLoading
                  : interpolate(messages.settings.onlineLookupCached, { count: formatNumber(lookedUp, locale) })}
              </ThemedText>
            )}
            <Collapsible title={messages.settings.logTitle}>
              {online.log.length === 0 ? (
                <ThemedText type="small" themeColor="textSecondary">{messages.settings.logEmpty}</ThemedText>
              ) : (
                online.log
                  .slice()
                  .reverse()
                  .map((entry, index) => (
                    <ThemedText key={`${entry.at}-${index}`} type="small">
                      {interpolate(messages.settings.logEntry, {
                        date: entry.at.slice(0, 16).replace('T', ' '),
                        provider: entry.provider,
                        ids: entry.ids.join(', '),
                      })}
                      {entry.error ? ` · ${interpolate(messages.settings.logError, { error: entry.error })}` : ''}
                    </ThemedText>
                  ))
              )}
            </Collapsible>
            {(lookedUp > 0 || online.log.length > 0) && (
              <Pressable
                accessibilityRole="button"
                onPress={online.clear}
                style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}>
                <ThemedText type="smallBold">{messages.settings.clearOnline}</ThemedText>
              </Pressable>
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safeArea: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.six,
  },
  backButton: {
    width: 44,
    height: 44,
    justifyContent: 'center',
  },
  backIcon: {
    fontSize: 36,
    lineHeight: 40,
  },
  title: {
    fontSize: 32,
    lineHeight: 40,
    marginTop: Spacing.two,
    marginBottom: Spacing.five,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  settingDescription: {
    flex: 1,
    gap: Spacing.one,
  },
  section: {
    gap: Spacing.three,
    marginTop: Spacing.five,
  },
  sectionTitle: {
    letterSpacing: 1.2,
  },
  textButton: {
    minHeight: 44,
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  pressed: {
    opacity: 0.65,
  },
});
