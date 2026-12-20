import { useEffect, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, X } from 'lucide-react-native';
import type { MobileFleetVehicle } from '../../../shared/mobile-fleet-inventory';
import { useSession } from '@/providers/session';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/theme';
import { Button, InlineError, SkeletonList, StatusBadge } from './ui';

export function VehicleSearchPicker({
  label = 'Xe *',
  value,
  selectedLabel,
  placeholder = 'Nhập biển số hoặc tên xe…',
  disabled = false,
  initialStore = '',
  restrictStore = '',
  onSelect,
}: {
  label?: string;
  value: string;
  selectedLabel: string;
  placeholder?: string;
  disabled?: boolean;
  initialStore?: string;
  restrictStore?: string;
  onSelect: (vehicle: MobileFleetVehicle) => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const reducedMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const filter = new URLSearchParams({
    search: debounced,
    store: restrictStore || (debounced ? '' : initialStore),
    availability: '',
    page: String(page),
  }).toString();

  const query = useQuery({
    queryKey: [
      'fleet-inventory-picker',
      api?.origin,
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      filter,
    ],
    queryFn: ({ signal }) => api!.fleetInventory(filter, signal),
    enabled: open && !!api && !!session,
    placeholderData: (prev) => prev,
    staleTime: 15_000,
  });

  const rows = query.data?.rows ?? [];

  return (
    <View style={{ gap: 5 }}>
      <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '600' }}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        onPress={() => {
          setSearch('');
          setDebounced('');
          setPage(1);
          setOpen(true);
        }}
        style={({ pressed }) => ({
          minHeight: 46,
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.controlBorder,
          backgroundColor: disabled ? theme.background : theme.surface,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          opacity: disabled ? 0.6 : pressed ? 0.72 : 1,
        })}
      >
        <Text
          style={{
            color: selectedLabel ? theme.text : theme.muted,
            fontSize: 15,
            flex: 1,
          }}
        >
          {selectedLabel || placeholder}
        </Text>
        {!disabled && <ChevronDown color={theme.muted} size={20} accessible={false} />}
      </Pressable>

      {open && (
        <Modal
          visible
          transparent
          animationType={reducedMotion ? 'none' : 'fade'}
          onRequestClose={() => setOpen(false)}
        >
          <SafeAreaProvider>
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            >
              <View style={{ flex: 1, backgroundColor: theme.scrim, justifyContent: 'flex-end' }}>
                <SafeAreaView
                  edges={['bottom', 'left', 'right']}
                  style={{
                    backgroundColor: theme.surface,
                    borderTopLeftRadius: 20,
                    borderTopRightRadius: 20,
                    maxHeight: '85%',
                    padding: 18,
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Text style={{ color: theme.text, fontSize: 18, fontWeight: '800', flex: 1 }}>
                      Chọn xe
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Đóng"
                      onPress={() => setOpen(false)}
                      style={{
                        minHeight: 44,
                        minWidth: 44,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <X color={theme.text} size={22} />
                    </Pressable>
                  </View>

                  <TextInput
                    value={search}
                    onChangeText={setSearch}
                    placeholder="Nhập biển số, tên xe hoặc cơ sở…"
                    placeholderTextColor={theme.muted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="search"
                    style={{
                      color: theme.text,
                      backgroundColor: theme.background,
                      borderColor: theme.controlBorder,
                      borderWidth: 1,
                      borderRadius: 10,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      minHeight: 46,
                      fontSize: 15,
                    }}
                  />

                  {query.isError && <InlineError message={query.error.message} />}

                  {query.isPending && !query.data ? (
                    <SkeletonList count={4} lines={2} />
                  ) : (
                    <FlatList
                      data={rows}
                      keyExtractor={(item) => String(item.id)}
                      keyboardShouldPersistTaps="handled"
                      ItemSeparatorComponent={() => (
                        <View style={{ height: 1, backgroundColor: theme.border }} />
                      )}
                      renderItem={({ item }) => {
                        const selected = String(item.id) === value;
                        return (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              onSelect(item);
                              setOpen(false);
                            }}
                            style={({ pressed }) => ({
                              paddingVertical: 12,
                              paddingHorizontal: 10,
                              gap: 5,
                              backgroundColor: selected
                                ? theme.tint
                                : pressed
                                  ? theme.background
                                  : 'transparent',
                              borderRadius: 8,
                            })}
                          >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <Text
                                style={{
                                  color: theme.text,
                                  fontSize: 15.5,
                                  fontWeight: '700',
                                  flex: 1,
                                }}
                              >
                                {item.license || `#${item.id}`} — {item.name || 'Chưa rõ tên xe'}
                              </Text>
                              {selected && <Check color={theme.primary} size={18} />}
                            </View>
                            <View
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                              }}
                            >
                              <Text style={{ color: theme.muted, fontSize: 13, flex: 1 }}>
                                {item.storeName || 'Chưa rõ cơ sở'}
                              </Text>
                              <StatusBadge status={item.status} />
                            </View>
                          </Pressable>
                        );
                      }}
                      ListEmptyComponent={
                        <Text style={{ color: theme.muted, paddingVertical: 20, textAlign: 'center' }}>
                          Không có xe phù hợp.
                        </Text>
                      }
                      ListFooterComponent={
                        query.data && query.data.pages > 1 ? (
                          <View style={{ flexDirection: 'row', gap: 8, paddingTop: 12 }}>
                            <Button
                              size="sm"
                              equalWidth
                              secondary
                              label="Trang trước"
                              disabled={page <= 1 || query.isFetching}
                              onPress={() => setPage((p) => Math.max(1, p - 1))}
                            />
                            <Button
                              size="sm"
                              equalWidth
                              secondary
                              label={`Trang sau (${page}/${query.data.pages})`}
                              disabled={page >= query.data.pages || query.isFetching}
                              onPress={() => setPage((p) => p + 1)}
                            />
                          </View>
                        ) : undefined
                      }
                    />
                  )}
                </SafeAreaView>
              </View>
            </KeyboardAvoidingView>
          </SafeAreaProvider>
        </Modal>
      )}
    </View>
  );
}
