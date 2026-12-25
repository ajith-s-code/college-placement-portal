import { AppShell } from '../components/AppShell';
import { EmptyState } from '../components/FeedbackStates';

export function Phase6PlaceholderPage({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <AppShell>
      <div className="space-y-6">
        <div className="border-b-2 border-ink pb-3">
          <h1 className="text-4xl font-extrabold leading-none text-ink uppercase">{title}</h1>
        </div>
        <EmptyState title="Coming in Phase 6" description={description} />
      </div>
    </AppShell>
  );
}
