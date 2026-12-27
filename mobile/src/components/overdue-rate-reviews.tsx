import {useState} from 'react';
import {Text, View} from 'react-native';
import {useQuery} from '@tanstack/react-query';
import {useScreenActive} from '@/hooks/use-screen-active';
import {useSession} from '@/providers/session';
import {dateTime, money, useTheme} from '@/theme';
import {Button, Card, InlineError} from './ui';

function rateLabel(rate: string | null) {
  return rate === null ? 'Chưa ghi nhận' : money(Number(rate));
}

export function OverdueRateReviews() {
  const {api, session} = useSession();
  const active = useScreenActive();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const query = useQuery({
    queryKey: ['overdue-rate-reviews', api?.origin, session?.user.id],
    queryFn: ({signal}) => api!.overdueRateReviews(signal),
    enabled: Boolean(api && session && active),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

  if (query.isError) {
    return <Card style={{gap: 8}}>
      <InlineError message="Chưa tải được cảnh báo đơn giá." />
      <Button secondary label="Tải lại cảnh báo" loading={query.isFetching} onPress={() => void query.refetch()} />
    </Card>;
  }
  const rows = query.data?.rows;
  if (!rows?.length) return null;

  return <Card style={{gap: 12}}>
    <Button secondary
      label={expanded ? 'Thu gọn cảnh báo đổi đơn giá' : 'Cảnh báo đổi đơn giá hợp đồng quá hạn'}
      onPress={() => setExpanded(value => !value)} />
    {expanded && rows.map(row => <View key={row.id} style={{gap: 4}}>
      <Text style={{color: theme.text, fontWeight: '700'}}>
        {row.code} · {rateLabel(row.previous_rate)} → {rateLabel(row.new_rate)}
      </Text>
      <Text style={{color: theme.muted}}>
        {row.store_name || 'Chưa ghi nhận cơ sở'} · {row.actor || 'Chưa ghi nhận người sửa'} · {dateTime(row.occurred_at)}
      </Text>
    </View>)}
  </Card>;
}
