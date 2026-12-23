import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateTime, humanize } from '../../lib/format';
import { useMe, type ClientMe } from '../../lib/scope';
import { Button, Empty, ErrorBanner, Loading, PageBand, Panel, useToast } from '../../components/ui';

type Doc = { id: string; filename: string; mime: string; size: string; section: string | null; uploaded_by_type: string; created_at: string };

/**
 * Fix list L16: after activation the client keeps a list of their documents (from onboarding
 * and since), can open them, and can add more, such as this month's invoices.
 */
export function PortalDocuments() {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe<ClientMe>();
  const fileRef = useRef<HTMLInputElement>(null);
  const list = useQuery({ queryKey: ['me', 'documents'], queryFn: () => api<{ items: Doc[] }>('/v1/me/documents') });
  const open = useMutation({
    mutationFn: (id: string) => api<{ url: string }>(`/v1/documents/${id}/download-url`),
    onSuccess: (r) => window.location.assign(r.url),
    onError: () => toast('Couldn’t open that file. Try again.', 'error'),
  });
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api('/v1/me/documents', { form });
    },
    onSuccess: () => {
      toast('Document uploaded. Your consultant has been told.');
      if (fileRef.current) fileRef.current.value = '';
      qc.invalidateQueries({ queryKey: ['me', 'documents'] });
    },
  });
  const canUpload = !!me.data?.canEdit && me.data.rights.includes('client.documents');
  const from = (t: string) => (t === 'staff' ? 'Your consultant' : t === 'onboarding' ? 'You, during onboarding' : 'You');

  return (
    <div className="stack">
      <PageBand
        title="Documents"
        sub="Invoices, menus and price lists shared with your consultant."
        actions={canUpload && (
          <>
            <input ref={fileRef} type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.csv,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); }} />
            <Button busy={upload.isPending} onClick={() => fileRef.current?.click()}>Upload a document</Button>
          </>
        )}
      />
      {upload.error && <ErrorBanner error={upload.error} />}
      <Panel flush>
        {list.error ? (
          <div className="panel-body"><ErrorBanner error={list.error} /></div>
        ) : !list.data ? (
          <div className="panel-body"><Loading /></div>
        ) : list.data.items.length === 0 ? (
          <Empty title="No documents yet">{canUpload ? 'Upload invoices, menus or price lists as PDF, image, CSV or Excel files up to 10 MB.' : 'Documents you add, and any your consultant shares with you, appear here.'}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table cards">
              <thead><tr><th>File</th><th>Added by</th><th>About</th><th>Added</th><th /></tr></thead>
              <tbody>
                {list.data.items.map((d) => (
                  <tr key={d.id}>
                    <td><strong>{d.filename}</strong><div className="small muted">{Math.max(1, Math.round(Number(d.size) / 1024))} KB</div></td>
                    <td data-label="Added by" className="small">{from(d.uploaded_by_type)}</td>
                    <td data-label="About" className="small">{d.section ? humanize(d.section) : <span className="muted">—</span>}</td>
                    <td data-label="Added" className="muted small">{dateTime(d.created_at)}</td>
                    <td className="num"><Button variant="ghost" size="small" busy={open.isPending && open.variables === d.id} onClick={() => open.mutate(d.id)}>Open</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
