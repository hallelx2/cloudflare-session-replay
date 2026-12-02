// Next.js generates PageProps per route at build time (`next typegen`); this stands in for it when typechecking the templates alone.
type PageProps<_Route extends string = string> = { params: Promise<Record<string, string>>; searchParams: Promise<Record<string, string | string[] | undefined>> };
