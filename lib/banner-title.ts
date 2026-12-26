/** The words on a homepage banner on a phone: the name of the category it opens, otherwise the owner's headline unless that only repeats the button ("Shop now"). */
export function bannerTitle(slide: { ctaHref: string; headline: string }, categories: Array<{ slug: string; name: string }>): string {
  const slug = /\/collections\/([^/?#]+)/.exec(slide.ctaHref)?.[1];
  const name = slug && categories.find((category) => category.slug === slug)?.name;
  if (name) return name;
  const headline = slide.headline.trim();
  return /^shop\b.{0,6}$/i.test(headline) ? "" : headline;
}
