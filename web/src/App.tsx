import { RouterProvider, createBrowserRouter } from 'react-router';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/ui';
import { AuthGate } from './lib/auth';
import { AddPage } from './pages/Add';
import { CollectionsPage } from './pages/Collections';
import { CopyPage } from './pages/CopyPage';
import { HomePage } from './pages/Home';
import { LibraryPage } from './pages/Library';
import { ScanPage } from './pages/Scan';
import { SettingsPage } from './pages/Settings';

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/scan', element: <ScanPage /> },
      { path: '/library', element: <LibraryPage /> },
      { path: '/add', element: <AddPage /> },
      { path: '/copies/:id', element: <CopyPage /> },
      { path: '/collections', element: <CollectionsPage /> },
      { path: '/settings', element: <SettingsPage /> },
      { path: '*', element: <p className="py-12 text-center text-neutral-500">Page not found.</p> },
    ],
  },
]);

export function App() {
  return (
    <ToastProvider>
      <AuthGate>
        <RouterProvider router={router} />
      </AuthGate>
    </ToastProvider>
  );
}
