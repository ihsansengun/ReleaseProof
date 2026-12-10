import Link from "next/link";
import { notFound } from "next/navigation";
import { getProductPage, money } from "@/lib/shop";
import { addToCartAction } from "../../actions";

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = /^[1-9][0-9]{0,8}$/.test(id) ? getProductPage(Number(id)) : null;
  if (!product) notFound();
  return (
    <>
      <p>
        <Link href="/">All products</Link>
      </p>
      <h1>{product.name}</h1>
      <p>{money(product.priceCents)}</p>
      {product.wasPriceCents !== undefined && <p className="was">Was {money(product.wasPriceCents)}</p>}
      <p>{product.description}</p>
      <form action={addToCartAction}>
        <input type="hidden" name="productId" value={product.id} />
        <button type="submit">Add to cart</button>
      </form>
    </>
  );
}
