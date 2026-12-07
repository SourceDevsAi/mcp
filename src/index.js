import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const text = z.string().trim().min(1);
const id = text.refine(value => !/[\\/\u0000-\u001f\u007f]/u.test(value) && value !== '.' && value !== '..', 'Expected a single dashboard identifier');
const search = text.optional();
const limit = max => z.number().int().min(1).max(max).optional();
const repoId = id.describe('ID of a repository attached to your dashboard account, not a URL');
const approved = z.literal(true).describe('Set to true only after the user explicitly approves this exact search');
const requestId = z.uuid().describe('Use a new UUID for a new search. Reuse the same UUID with the same search arguments if retrying.');
const retryCompanySearch = ' Do not retry automatically. If the user approves a retry with the same search arguments, reuse the same requestId.';
const developerQuery = text.describe('Describe the developer experience, technologies, and kind of work you need.');
const companyQuery = text.describe('Describe the engineering work, codebase, or tech stack you want to work with.');
const instructions = [
  'For discovery, start with public_find_developers or public_find_companies. These free lookups return up to 10 matches and do not spend search credits. Fetch profiles, skills, or tech stacks only for relevant matches, using IDs from the results.',
  'For saved searches, list the matching dashboard history and open the requested result by its search ID instead of running it again. For repository-based searches, list the account repositories first. For a replacement search, get the contributor ID from company_repository_maintainers for that same repository.',
  'New dashboard searches save history. Before running one, show the exact inputs and get explicit user approval. For a company search, check company_billing_summary and disclose that a new search uses one credit. Do not retry automatically; reuse the same requestId and inputs for an approved company retry.',
  'If a signed-in tool is unavailable, direct the user to MCP Setup in their SourceDevs dashboard. Never ask them to paste a session token into chat.',
].join('\n\n');
const tools = [
  ['public_company_profile', 'Retrieve a public company profile using the companyId from public_find_companies. Use public_company_stack with the same ID for technology details.', 'public/companies/:id/profile'],
  ['public_company_stack', 'Inspect a public company\'s technology stack using the companyId from public_find_companies. Use this to check technologies for a shortlisted company.', 'public/companies/:id/stack'],
  ['public_developer_profile', 'Retrieve a public developer profile using a developerId from public_find_developers or public_top_developers. Use public_developer_skills with the same ID for language and skill details.', 'public/developers/:id/profile'],
  ['public_developer_skills', 'Inspect a public developer\'s indexed skills and languages using a developerId from public_find_developers or public_top_developers.', 'public/developers/:id/skills'],
  ['public_repository_profile', 'Retrieve a public SourceDevs repository by its repository ID, not a GitHub URL or raw code. Returns repository details, linked maintainers, and developers matched by similarity to its indexed code.', 'public/repositories/:id/profile'],
  ['public_find_developers', 'Search for developers by describing relevant experience, tech stack, and project work. Free public search returns up to 10 matches with no sign-in or search credits. Use a returned developerId with public_developer_profile or public_developer_skills. For a saved search and plan-based result limits, sign in or register at https://sourcedevs.ai/signup/company and use company_search_text.', 'public/developers/search', { query: developerQuery }],
  ['public_find_companies', 'Search for companies by describing the engineering work or tech stack you want to work with. Free public search returns up to 10 matches with no sign-in or search credits. Use a returned companyId with public_company_profile or public_company_stack. For saved searches, sign in or register at https://sourcedevs.ai/signup/developer and use developer_search_text or developer_search_repository.', 'public/companies/search', { query: companyQuery }],
  ['public_top_developers', 'Find up to 10 publicly listed developers ranked by package usage. Use the package or stack filters when you know the technology; use public_find_developers for a broader description. Follow up with public_developer_profile using a returned developerId.', 'public/top/developers', { search, stack: search, package: search, limit: limit(10) }],
  ['public_top_packages', 'Browse popular packages or find a package by name. Returns up to 100 packages; pass a package name to public_top_developers to find developers who use it.', 'public/top/packages', { search, limit: limit(100) }],
  ['developer_stats', 'Review activity and visibility statistics for the signed-in developer. For saved results, use developer_search_history instead.', 'dev/stats'],
  ['developer_preferences', 'Read the signed-in developer\'s profile and work preferences, such as availability and rate. Does not update them.', 'dev/preferences'],
  ['developer_repositories', 'List repositories linked to the signed-in developer account. Choose a returned repository ID for developer_search_repository; do not pass the repository URL.', 'dev/repositories'],
  ['developer_skills', 'Read the signed-in developer\'s indexed skills. To inspect another developer, use public_developer_skills with their developerId.', 'dev/skills'],
  ['developer_search_history', 'List recent saved company searches from the signed-in developer dashboard. Use a returned search ID with developer_search_history_item instead of running a search again.', 'dev/search-history'],
  ['developer_search_history_item', 'Open saved company-search results using a search ID from developer_search_history. Does not rerun the search.', 'dev/search-history/:id'],
  ['company_stats', 'Review activity and visibility statistics for the signed-in company. To check available searches, use company_billing_summary instead.', 'company/stats'],
  ['company_profile', 'Read the signed-in company\'s own dashboard profile. To inspect another company, use public_company_profile with its companyId.', 'company/profile'],
  ['company_stack', 'Read the signed-in company\'s technology stack. To inspect another company\'s stack, use public_company_stack with its companyId.', 'company/stack'],
  ['company_repositories', 'List repositories linked to the signed-in company account. Use a returned repository ID for company_search_repository or company_repository_maintainers.', 'company/repositories'],
  ['company_repository_maintainers', 'List maintainers and commit summaries for a repository ID from company_repositories. Use the selected maintainer ID as contributorId in company_search_replacement with the same repository ID.', 'company/repositories/:id/maintainers'],
  ['company_billing_summary', 'Check the signed-in company\'s remaining search allowance and plan result limit before proposing a company search. Does not consume a credit or change billing.', 'payment/company/billing'],
  ['company_search_history', 'List recent saved recruiting searches from the signed-in company dashboard. Use a returned search ID with company_search_history_item to revisit results without spending another credit.', 'company/search-history'],
  ['company_search_history_item', 'Open saved recruiting results using a search ID from company_search_history. Does not rerun the search or consume a credit.', 'company/search-history/:id'],
  ['developer_search_text', 'Find companies by describing the engineering work or tech stack you want. Use this signed-in developer search when the user wants saved results; use public_find_companies for a quick public lookup. No company search credits are used.', 'dev/search', { query: companyQuery }, 'text'],
  ['developer_search_repository', 'Find companies with code similar to an indexed repository you linked to your developer account. Get repoId from developer_repositories. No company search credits are used.', 'dev/search', { repoId }, 'repository'],
  ['company_search_text', 'Find developers by describing the experience, stack, and project work you need. Use this for a saved company recruiting search with plan-based result limits, or public_find_developers for a free public lookup.', 'company/search/idempotent', { query: developerQuery }, 'text'],
  ['company_search_repository', 'Find developers with experience similar to the indexed code in one of your company\'s linked repositories. Get repoId from company_repositories.', 'company/search/idempotent', { repoId }, 'repository'],
  ['company_search_replacement', 'Find developers with experience similar to a specific contributor\'s work in one of your company\'s linked repositories. Get repoId from company_repositories and contributorId from company_repository_maintainers for that same repository.', 'company/search/idempotent', { repoId, contributorId: id.describe('Maintainer ID from company_repository_maintainers for this repository') }, 'replacement'],
];

function readOrigin(value) {
  const error = 'Set SOURCEDEVS_API_URL to the backend HTTP(S) origin, without credentials, path, query or fragment.';
  let url;
  try { url = new URL(value); } catch { throw new Error(error); }
  if (!['http:', 'https:'].includes(url.protocol) || !/^https?:\/\/[^/?#@\\]+\/?$/i.test(value.trim()) || url.pathname !== '/') {
    throw new Error(error);
  }
  return url.origin;
}

const failure = text => ({ isError: true, content: [{ type: 'text', text }] });

try {
  const apiUrl = process.env.SOURCEDEVS_API_URL;
  const origin = readOrigin(apiUrl ?? process.env.AI_HIRING_API_URL);
  // Keep each credential paired with its configured origin during the rename.
  const token = (apiUrl === undefined ? process.env.AI_HIRING_TOKEN : process.env.SOURCEDEVS_TOKEN)?.trim();
  const server = new McpServer({ name: 'sourcedevs', version: '0.1.0' }, { instructions });

  for (const [name, description, route, fields = {}, mode] of tools) {
    const authenticated = !route.startsWith('public/');
    if (authenticated && !token) continue;
    const takesId = route.includes(':id');
    const companySearch = Boolean(mode && route.startsWith('company/'));
    const searchNotice = mode ? ' Starts and saves a new dashboard search. Obtain explicit user approval for the exact arguments before running it.' : '';
    const companyNotice = companySearch ? ' Uses one company search credit for a new search. Check remaining allowance with company_billing_summary and disclose the credit cost before asking for approval.' : '';
    const retryNotice = companySearch ? retryCompanySearch : mode ? ' Do not retry automatically. Check developer_search_history before requesting approval to run again.' : '';
    server.registerTool(name, {
      description: description + searchNotice + companyNotice + retryNotice,
      inputSchema: z.strictObject(mode ? { ...fields, approved, ...(companySearch ? { requestId } : {}) } : takesId ? { id } : fields),
      annotations: { readOnlyHint: !mode, destructiveHint: companySearch, openWorldHint: true },
    }, async (args, { signal }) => {
      let response;
      let body;
      try {
        const path = takesId ? route.replace(':id', encodeURIComponent(args.id)) : route;
        const url = new URL(`/api/v1/${path}`, origin);
        const headers = { Accept: 'application/json', ...(authenticated ? { Authorization: token } : {}) };
        let payload;
        if (mode) {
          headers['Content-Type'] = 'application/json';
          if (companySearch) headers['Idempotency-Key'] = args.requestId;
          payload = { mode };
          for (const key of Object.keys(fields)) payload[key] = args[key];
        } else {
          for (const key of Object.keys(fields)) {
            if (args[key] !== undefined) url.searchParams.set(key, String(args[key]));
          }
        }
        // Dashboard sessions are looked up using the complete header value, without a Bearer prefix.
        response = await fetch(url, {
          method: mode ? 'POST' : 'GET',
          redirect: 'error',
          headers,
          body: mode ? JSON.stringify(payload) : undefined,
          signal: AbortSignal.any([signal, AbortSignal.timeout(mode ? 55_000 : 15_000)]),
        });
        if (!response.ok) {
          await response.body?.cancel();
          const authHint = authenticated && [401, 403].includes(response.status) ? ' Check your dashboard session and account role.' : '';
          const setupHint = companySearch && response.status === 404 ? ' Company search requires a backend that supports the idempotent endpoint.' : '';
          return failure(`SourceDevs API returned HTTP ${response.status}.${authHint}${setupHint}${retryNotice}`);
        }
        body = await response.json();
      } catch {
        const outcome = mode ? ' The search outcome is unknown.' : '';
        return failure(`Could not read the SourceDevs API response. Check the backend origin and availability. Redirects are not followed.${outcome}${retryNotice}`);
      }
      if (body?.status !== 'success') {
        return failure(mode
          ? `SourceDevs API rejected the search. Check the dashboard session, account role, and search inputs.${companySearch ? ' Check available credits with company_billing_summary.' : ''}${retryNotice}`
          : authenticated
          ? 'SourceDevs API rejected the request. Check your dashboard session, account role, and any supplied ID.'
          : 'SourceDevs API rejected the public request. Check the supplied inputs.');
      }
      let data = body.data;
      if (route === 'payment/company/billing') data = body.data?.summary;
      if (name === 'company_repository_maintainers') {
        if (!Array.isArray(data?.maintainers)) return failure('SourceDevs API returned an invalid repository maintainer list.');
        data = { maintainers: data.maintainers.map(({ id, name, commitCount, lastCommitAt }) => ({ id, name, commitCount, lastCommitAt })) };
      }
      const result = { data: data ?? null };
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    });
  }

  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
