import Link from "next/link";
import { REGISTRATION_MESSAGES, type RegistrationProblem } from "@/lib/shop";
import { registerAction } from "../actions";

const isProblem = (value: unknown): value is RegistrationProblem =>
  typeof value === "string" && Object.hasOwn(REGISTRATION_MESSAGES, value);

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  return (
    <>
      <h1>Create an account</h1>
      {isProblem(error) && (
        <p role="alert" className="notice error">
          {REGISTRATION_MESSAGES[error]}
        </p>
      )}
      <form action={registerAction}>
        <label htmlFor="name">Name</label>
        <input id="name" name="name" autoComplete="name" required />
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required />
        <label htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="new-password" required />
        <label htmlFor="confirm">Confirm password</label>
        <input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
        <p>
          <button type="submit">Create account</button>
        </p>
      </form>
      <p>
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </>
  );
}
