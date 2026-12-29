import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SignedOut } from '@/lib/api';

export function Problem({ error }: { error: Error }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{error instanceof SignedOut ? 'Signed out' : "That didn't work"}</AlertTitle>
      <AlertDescription className="break-words">
        <p>{error.message}</p>
        {error instanceof SignedOut && (
          <Button size="sm" variant="outline" onClick={() => location.reload()}>
            Reload
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-6 w-full" />
      ))}
    </div>
  );
}

export function PageTitle({ children, about }: { children: ReactNode; about?: ReactNode }) {
  return (
    <div className="space-y-1">
      <h1 className="text-2xl font-semibold tracking-tight">{children}</h1>
      {about && <p className="text-sm text-muted-foreground">{about}</p>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
}
