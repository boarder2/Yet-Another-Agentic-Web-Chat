import type { Metadata } from 'next';
import { safeNextPath } from '@/lib/auth/shared';
import LoginCard from './LoginCard';

export const metadata: Metadata = { title: 'Sign in - YAAWC' };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  return (
    <LoginCard next={safeNextPath(typeof next === 'string' ? next : null)} />
  );
}
