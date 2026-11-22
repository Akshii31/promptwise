import { AppShell } from '@/components/AppShell';
import { OptimizerWorkspace } from '@/components/OptimizerWorkspace';

export default function App() {
  return (
    <AppShell surface="sidepanel">
      <OptimizerWorkspace surface="sidepanel" />
    </AppShell>
  );
}
