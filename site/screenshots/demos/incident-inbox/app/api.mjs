// Customer API handlers (demo app).
export function createCustomer(body) {
  if (!body.company) return {status: 422, body: {error: 'company is required', field: 'company'}};
  const domain = body.website.replace(/^https?:\/\//, '').split('/')[0];
  return {status: 201, body: {id: 1042, company: body.company, domain}};
}
