import path from 'node:path';
import { bootstrapperSourceDirectory, checkoutResource, hasNestedSource } from './checkoutLayout';

/** The compiled package and installed runtime keep their own resource root. */
export function checkoutRoot(): string {
  return path.resolve(__dirname, '../../..');
}

export function checkoutPath(...parts: string[]): string {
  return path.join(checkoutRoot(), ...parts);
}

export function sourceBootstrapperRoot(checkout: string): string {
  return hasNestedSource(checkout) ? path.join(checkout, bootstrapperSourceDirectory) : checkout;
}

export function sourceCheckoutRoot(runtimeRoot = checkoutRoot()): string {
  const parent = path.resolve(runtimeRoot, '../..');
  return sourceBootstrapperRoot(parent) === runtimeRoot ? parent : runtimeRoot;
}

/** Lifecycle paths stay flat in an installed image and follow the source layout in a checkout. */
export function runtimeResource(root: string, relative: string): string {
  return path.resolve(root) === checkoutRoot()
    ? path.join(root, relative)
    : checkoutResource(root, relative);
}

/** Prefer the executing image's flat package for its own runtime checkout. */
export function bootstrapperRuntimeRoot(checkout = checkoutRoot()): string {
  if (!path.isAbsolute(checkout)) {
    throw Error('absolute-checkout-required');
  }

  return path.resolve(checkout) === checkoutRoot() ? checkout : sourceBootstrapperRoot(checkout);
}

export function cliPath(checkout = checkoutRoot()): string {
  return path.join(bootstrapperRuntimeRoot(checkout), 'dist/cli/main.js');
}

export function cliArguments(
  command: string,
  args: readonly string[],
  checkout = checkoutRoot(),
): string[] {
  return [cliPath(checkout), command, ...args];
}
