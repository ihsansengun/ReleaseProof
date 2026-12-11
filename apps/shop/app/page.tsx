import Link from "next/link";
import { isSort, money, sortedProducts, SORTS, wasPriceOf } from "@/lib/shop";
import { addToCartAction } from "./actions";

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string }>;
}) {
  const { sort: asked } = await searchParams;
  const sort = isSort(asked) ? asked : "featured";
  return (
    <>
      <h1>Products</h1>
      <div className="toolbar">
        <form action="/search" method="get" role="search" className="inline">
          <label htmlFor="q">Search products</label>
          <input id="q" name="q" type="search" />
          <button type="submit">Search</button>
        </form>
        <form action="/" method="get" className="inline">
          <label htmlFor="sort">Sort by</label>
          <select id="sort" name="sort" defaultValue={sort}>
            {Object.entries(SORTS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <button type="submit">Sort</button>
        </form>
      </div>
      <ul className="products">
        {sortedProducts(sort).map((p) => {
          const was = wasPriceOf(p);
          return (
            <li key={p.id}>
              <h2>
                <Link href={`/products/${p.id}`}>{p.name}</Link>
              </h2>
              <p>{money(p.priceCents)}</p>
              {was !== undefined && <p className="was">Was {money(was)}</p>}
              <form action={addToCartAction}>
                <input type="hidden" name="productId" value={p.id} />
                <button type="submit" aria-label={`Add ${p.name} to cart`}>
                  Add to cart
                </button>
              </form>
            </li>
          );
        })}
      </ul>
    </>
  );
}
