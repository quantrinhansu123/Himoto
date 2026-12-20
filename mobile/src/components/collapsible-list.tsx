import { useState, type PropsWithChildren } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { useTheme } from '@/theme';

export function CollapsibleList({
  title,
  count,
  summary,
  collapse = count > 4,
  keepMounted = false,
  expanded,
  onExpandedChange,
  children,
}: PropsWithChildren<{
  title: string;
  count: number;
  summary?: string;
  collapse?: boolean;
  keepMounted?: boolean;
  expanded?: boolean;
  onExpandedChange?: (open: boolean) => void;
}>) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const isExpanded = expanded ?? open;
  const Chevron = isExpanded ? ChevronUp : ChevronDown;
  if (!count && !collapse) return null;

  return (
    <View style={styles.section}>
      {collapse && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded: isExpanded }}
          aria-expanded={isExpanded}
          onPress={() => {
            const next = !isExpanded;
            if (onExpandedChange) onExpandedChange(next);
            else setOpen(next);
          }}
          style={({ pressed }) => [
            styles.header,
            { backgroundColor: isExpanded ? theme.tint : theme.surface, borderColor: theme.controlBorder, opacity: pressed ? 0.75 : 1 },
          ]}
        >
          <View style={styles.label}>
            <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
            {summary !== "" && <Text style={[styles.summary, { color: theme.muted }]}>{summary ?? `${count} mục`}</Text>}
          </View>
          <Chevron size={20} color={theme.muted} accessible={false} />
        </Pressable>
      )}
      {(!collapse || isExpanded || keepMounted) && <View style={[styles.section, collapse && !isExpanded && { display: 'none' }]}>{children}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  header: {
    minHeight: 48, paddingVertical: 9, paddingHorizontal: 12, borderWidth: 1, borderRadius: 12,
    flexDirection: 'row', alignItems: 'center', gap: 12,
  },
  label: { flex: 1, gap: 3 },
  title: { fontSize: 15, fontWeight: '700' },
  summary: { fontSize: 13, lineHeight: 18 },
});
