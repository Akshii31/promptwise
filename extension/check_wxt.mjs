/** Check required WXT_* environment variables. */
const missing = []
const check = (name, optional = false) => {
  const value = process.env[name]
  if (!value) {
    if (optional) return
    missing.push(name)
  }
}
check('WXT_API_BASE_URL', true)
check('WXT_FIREBASE_API_KEY')
check('WXT_FIREBASE_AUTH_DOMAIN')
check('WXT_FIREBASE_PROJECT_ID')
check('WXT_FIREBASE_APP_ID')
check('WXT_GOOGLE_OAUTH_CLIENT_ID')
if (missing.length) {
  console.error('Missing WXT environment variables:')
  missing.forEach(n => console.error('  - ' + n))
  process.exit(1)
}
console.log('All required WXT environment variables are present.')
