import { useMe, type ClientMe } from '../../lib/scope';
import { Loading, PageBand } from '../../components/ui';
import { SalesView } from '../../features/costing/SalesView';

export function PortalSales() {
  const me = useMe<ClientMe>();
  if (!me.data) return <Loading />;
  return (
    <div className="stack">
      <PageBand title="Sales" sub="What you sold each month, so we can see which dishes earn the most." />
      <SalesView scope={{ kind: 'client', canEdit: me.data.canEdit, rights: me.data.rights }} />
    </div>
  );
}
