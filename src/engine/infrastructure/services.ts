import type { ServiceKind } from '../../shared/index.js'

/** Packages that are named as services. Anything outside this table is never called a service. */
export interface KnownService { id: string; label: string; kind: ServiceKind; /** Variable names start with this. */ key: string; packages?: string[]; prefix?: string }

export const knownServices: KnownService[] = [
  { id: 'stripe', label: 'Stripe', kind: 'payments', key: 'STRIPE', packages: ['stripe', '@stripe/stripe-js'] },
  { id: 'resend', label: 'Resend', kind: 'email', key: 'RESEND', packages: ['resend'] },
  { id: 'nodemailer', label: 'Nodemailer', kind: 'email', key: 'SMTP', packages: ['nodemailer'] },
  { id: 'sendgrid', label: 'SendGrid', kind: 'email', key: 'SENDGRID', packages: ['@sendgrid/mail'] },
  { id: 'twilio', label: 'Twilio', kind: 'sms', key: 'TWILIO', packages: ['twilio'] },
  { id: 'openai', label: 'OpenAI', kind: 'ai', key: 'OPENAI', packages: ['openai'] },
  { id: 'anthropic', label: 'Anthropic', kind: 'ai', key: 'ANTHROPIC', packages: ['@anthropic-ai/sdk'] },
  { id: 'aws', label: 'AWS', kind: 'cloud', key: 'AWS', prefix: '@aws-sdk/' },
  { id: 'firebase', label: 'Firebase', kind: 'cloud', key: 'FIREBASE', packages: ['firebase', 'firebase-admin'] },
  { id: 'upstash', label: 'Upstash', kind: 'database', key: 'UPSTASH', packages: ['@upstash/redis', '@upstash/ratelimit'] },
  { id: 'cloudinary', label: 'Cloudinary', kind: 'storage', key: 'CLOUDINARY', packages: ['cloudinary'] },
  { id: 'vercel-blob', label: 'Vercel Blob', kind: 'storage', key: 'BLOB', packages: ['@vercel/blob'] },
  { id: 'supabase', label: 'Supabase', kind: 'database', key: 'SUPABASE', packages: ['@supabase/supabase-js'] },
]
