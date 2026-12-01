import { useMe, type ClientMe } from '../../lib/scope';
import { Loading } from '../../components/ui';
import { SalesView } from '../../features/costing/SalesView';

export function PortalSales() {
  const me = useMe<ClientMe>();
  if (!me.data) return <Loading />;
  return <SalesView scope={{ kind: 'client', canEdit: me.data.canEdit }} />;
}
