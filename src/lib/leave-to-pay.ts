/**
 * Send the customer off to a payment (or card) page. If they back out with the
 * browser's Back button, phones often bring our page back exactly as they left
 * it: the button still greyed out saying "Redirecting…", and the balance as it
 * was before. So when the page comes back that way, load it fresh.
 */
export function leaveToPay(url: string, win: Window = window): void {
  win.addEventListener("pageshow", (e) => {
    if ((e as PageTransitionEvent).persisted) win.location.reload();
  });
  win.location.href = url;
}
