// LedgerPro — Tier 1 contract, derived from specs/ledgerpro.md.
// Every role list below must trace to a line in the spec, not to observed behaviour.
export default {
  name: 'ledgerpro',
  base: process.env.TEST_BASE || 'http://localhost:3000',
  authPrefix: '/auth',
  apiPrefix: '/api',
  healthPath: '/health',
  dbUrlVar: 'DATABASE_URL',
  password: 'TestPass1!',

  roles: ['owner', 'admin', 'accountant', 'viewer'],
  signupRole: 'owner',

  entities: [
    {
      path: 'accounts',
      create: { name: 'Cash', account_type: 'asset', currency: 'USD' },
      update: { name: 'Cash renamed' },
      transition: 'archived',
      can: {
        create: ['admin'],
        read: ['owner', 'admin', 'accountant', 'viewer'],
        update: ['owner', 'admin'],
        delete: ['admin'],
        transition: ['owner', 'admin'],
      },
    },
    {
      path: 'customers',
      create: (s) => ({ name: 'Acme', email: `acme${s}${Math.random().toString(36).slice(2, 7)}@c.io`, tax_id: 'TAX-123', billing_address: '1 St' }),
      update: { name: 'Acme renamed' },
      transition: null, // spec declares no state machine for customers
      can: {
        create: ['accountant', 'admin'],
        read: ['owner', 'admin', 'accountant', 'viewer'],
        update: ['accountant', 'admin'],
        delete: ['admin'],
      },
    },
  ],
};
