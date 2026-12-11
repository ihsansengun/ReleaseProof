import Link from "next/link";
import { money, searchProducts } from "@/lib/shop";
import { addToCartAction } from "../actions";

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { q } = await searchParams;
  const query = (Array.isArray(q) ? q[0] : q ?? "").trim();
  const results = query ? searchProducts(query) : [];
  return (
    <>
      <h1>Search</h1>
      <form action="/search" method="get" role="search" className="inline">
        <label htmlFor="q">Search products</label>
        <input id="q" name="q" type="search" defaultValue={query} />
        <button type="submit">Search</button>
      </form>
      {!query ? (
        <p>Enter a product name to search for.</p>
      ) : results.length === 0 ? (
        <p>No products match &ldquo;{query}&rdquo;.</p>
      ) : (
        <>
          <p>
            {results.length === 1 ? "1 product matches" : `${results.length} products match`} &ldquo;{query}&rdquo;.
          </p>
          <ul className="products">
            {results.map((p) => (
              <li key={p.id}>
                <h2>
                  <Link href={`/products/${p.id}`}>{p.name}</Link>
                </h2>
                <p>{money(p.priceCents)}</p>
                <form action={addToCartAction}>
                  <input type="hidden" name="productId" value={p.id} />
                  <button type="submit" aria-label={`Add ${p.name} to cart`}>
                    Add to cart
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </>
      )}
      <p>
        <Link href="/">All products</Link>
      </p>
    </>
  );
}
