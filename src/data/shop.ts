// Mock catalog for the WinterGear shop. Images live in public/shop/ — swap any
// path here for a real photo (e.g. /shop/products/summit-ski-jacket.webp).

export type CategoryId = 'ski' | 'outerwear' | 'accessories';

export interface Product {
  id: string;
  slug: string;
  name: string;
  price: number;
  compareAt?: number;
  category: CategoryId;
  image: string;
  tagline: string;
  description: string;
  features: string[];
  sizes: string[];
  color: string;
  rating: number;
  reviewCount: number;
  badge?: 'New' | 'Bestseller' | 'Sale';
  featured?: boolean;
  stock: number;
}

export interface Collection {
  id: CategoryId;
  title: string;
  blurb: string;
  cta: string;
  image: string;
  /** CSS background-position for wide crops (e.g. the collection page banner). */
  focus?: string;
}

export interface HeroSlide {
  eyebrow: string;
  title: string;
  text: string;
  cta: string;
  href: string;
  image: string;
}

const img = (slug: string) => `/shop/products/${slug}.webp`;

export const COLLECTIONS: Collection[] = [
  {
    id: 'ski',
    title: 'Ski Collection',
    blurb: 'Performance gear for the resort and beyond.',
    cta: 'Explore skiing',
    image: '/shop/collection-ski.webp',
  },
  {
    id: 'outerwear',
    title: 'Outerwear Collection',
    blurb: 'Premium jackets, pants, and layers built for winter conditions.',
    cta: 'Explore outerwear',
    image: '/shop/collection-outerwear.webp',
  },
  {
    id: 'accessories',
    title: 'Accessories',
    blurb: 'Helmets, goggles, gloves and the small things that make a big day.',
    cta: 'Explore accessories',
    image: '/shop/collection-accessories.webp',
    focus: 'center 64%',
  },
];

export const CATEGORY_LABEL: Record<CategoryId, string> = {
  ski: 'Ski & Snowboard',
  outerwear: 'Outerwear & Layers',
  accessories: 'Accessories',
};

export const HERO_SLIDES: HeroSlide[] = [
  {
    eyebrow: 'Premium winter gear',
    title: 'Built for the mountains',
    text: 'High-performance apparel and equipment for ski, snowboard, and alpine adventures.',
    cta: 'Shop the collection',
    href: '/products',
    image: '/shop/hero-1.webp',
  },
  {
    eyebrow: 'New season',
    title: 'Layer up for first chair',
    text: 'Waterproof shells, warm insulation and merino base layers, ready for the cold.',
    cta: 'Shop outerwear',
    href: '/collections/outerwear',
    image: '/shop/hero-2.webp',
  },
  {
    eyebrow: 'Free shipping over €200',
    title: 'Gear up before the snow',
    text: 'Fast delivery across Europe and free returns within 30 days.',
    cta: 'Browse all gear',
    href: '/products',
    image: '/shop/hero-3.webp',
  },
];

export const PRODUCTS: Product[] = [
  {
    id: 'wg-101',
    slug: 'summit-ski-jacket',
    name: 'Summit Ski Jacket',
    price: 399,
    category: 'outerwear',
    image: img('summit-ski-jacket'),
    tagline: '3-layer waterproof shell with a helmet-compatible hood.',
    description:
      'Our warmest storm shell. A 3-layer 20K/20K membrane keeps snow out while pit zips dump heat on the skin track. Lightweight synthetic insulation is mapped to the core so you stay warm on the lift without overheating on the way down.',
    features: ['20K/20K waterproof membrane', 'Helmet-compatible hood', 'Pit zips & powder skirt', 'Recycled synthetic insulation'],
    sizes: ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
    color: 'Ember Orange',
    rating: 4.8,
    reviewCount: 126,
    badge: 'Bestseller',
    featured: true,
    stock: 14,
  },
  {
    id: 'wg-102',
    slug: 'alpine-pro-skis',
    name: 'Alpine Pro Skis',
    price: 799,
    category: 'ski',
    image: img('alpine-pro-skis'),
    tagline: 'All-mountain carving skis with a titanal core.',
    description:
      'A stable, precise all-mountain ski. Twin titanal sheets and a poplar core give edge grip on hardpack, while early tip rocker keeps it playful when the snow gets soft. Bindings included.',
    features: ['Poplar & titanal core', '84 mm waist', 'Tip rocker, camber underfoot', 'Bindings included'],
    sizes: ['163 cm', '170 cm', '177 cm', '184 cm'],
    color: 'Carbon / Orange',
    rating: 4.7,
    reviewCount: 58,
    featured: true,
    stock: 6,
  },
  {
    id: 'wg-103',
    slug: 'ridge-snow-pants',
    name: 'Ridge Snow Pants',
    price: 249,
    category: 'outerwear',
    image: img('ridge-snow-pants'),
    tagline: 'Durable insulated pants with cargo pockets.',
    description:
      'Built for long days and deep snow. Reinforced kick patches, boot gaiters and two cargo pockets big enough for a phone and a snack. Adjustable waist so they fit over every layer.',
    features: ['15K waterproof fabric', 'Reinforced kick patches', 'Thigh vents', 'Adjustable waist'],
    sizes: ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
    color: 'Graphite',
    rating: 4.6,
    reviewCount: 89,
    featured: true,
    stock: 22,
  },
  {
    id: 'wg-104',
    slug: 'summit-gloves',
    name: 'Summit Gloves',
    price: 99,
    category: 'accessories',
    image: img('summit-gloves'),
    tagline: 'Leather-palm gloves with a waterproof insert.',
    description:
      'Warm, dexterous and tough. Goat leather palms, a waterproof breathable insert and a long cuff that seals over your jacket sleeve. Touchscreen-compatible fingertips.',
    features: ['Goat leather palm', 'Waterproof insert', 'Touchscreen fingertips', 'Wrist leashes'],
    sizes: ['S', 'M', 'L', 'XL'],
    color: 'Black / Orange',
    rating: 4.5,
    reviewCount: 211,
    featured: true,
    stock: 40,
  },
  {
    id: 'wg-105',
    slug: 'alpine-helmet',
    name: 'Alpine Helmet',
    price: 179,
    category: 'accessories',
    image: img('alpine-helmet'),
    tagline: 'Lightweight helmet with rotational impact protection.',
    description:
      'A low-profile in-mould helmet with a rotational impact liner, adjustable vents and a goggle clip at the back. The fit dial dials in a secure fit even with a beanie underneath.',
    features: ['Rotational impact liner', 'Adjustable vents', 'Fit dial', 'Audio-ready ear pads'],
    sizes: ['S', 'M', 'L'],
    color: 'Matte Black',
    rating: 4.7,
    reviewCount: 74,
    featured: true,
    stock: 18,
  },
  {
    id: 'wg-106',
    slug: 'peak-goggles',
    name: 'Peak Goggles',
    price: 159,
    category: 'accessories',
    image: img('peak-goggles'),
    tagline: 'Wide-view mirrored lens for bright days.',
    description:
      'A frameless cylindrical lens with an anti-fog coating and a sunset mirror finish that boosts contrast in flat light. Fits over most glasses and pairs perfectly with the Alpine Helmet.',
    features: ['Anti-fog double lens', '100% UV protection', 'OTG compatible', 'Silicone-backed strap'],
    sizes: ['One size'],
    color: 'Sunset Mirror',
    rating: 4.6,
    reviewCount: 97,
    badge: 'New',
    featured: true,
    stock: 25,
  },
  {
    id: 'wg-107',
    slug: 'touring-ski-boots',
    name: 'Touring Ski Boots',
    price: 449,
    category: 'ski',
    image: img('touring-ski-boots'),
    tagline: 'Walk/ski mode boots for the skin track and the descent.',
    description:
      'A 55° range of motion in walk mode and a stiff 120 flex when locked. Tech inserts work with pin bindings, and the heat-mouldable liner fits straight out of the box.',
    features: ['120 flex', '55° walk mode', 'Tech inserts', 'Heat-mouldable liner'],
    sizes: ['25.5', '26.5', '27.5', '28.5', '29.5'],
    color: 'Black / Orange',
    rating: 4.4,
    reviewCount: 39,
    featured: true,
    stock: 9,
  },
  {
    id: 'wg-108',
    slug: 'freeride-snowboard',
    name: 'Freeride Snowboard',
    price: 549,
    compareAt: 629,
    category: 'ski',
    image: img('freeride-snowboard'),
    tagline: 'Directional board that floats through powder.',
    description:
      'A setback stance and tapered shape for effortless float. Hybrid camber pops out of turns while the sintered base stays fast all season.',
    features: ['Directional shape', 'Hybrid camber', 'Sintered base', 'Carbon stringers'],
    sizes: ['152 cm', '156 cm', '160 cm'],
    color: 'Ember Fade',
    rating: 4.8,
    reviewCount: 44,
    badge: 'Sale',
    stock: 7,
  },
  {
    id: 'wg-109',
    slug: 'carbon-ski-poles',
    name: 'Carbon Ski Poles',
    price: 89,
    category: 'ski',
    image: img('carbon-ski-poles'),
    tagline: 'Feather-light carbon poles with powder baskets.',
    description: 'Stiff, light carbon shafts with ergonomic grips and interchangeable powder baskets.',
    features: ['Carbon shaft', 'Ergonomic grips', 'Powder baskets', 'Adjustable straps'],
    sizes: ['115 cm', '120 cm', '125 cm', '130 cm'],
    color: 'Black',
    rating: 4.3,
    reviewCount: 31,
    stock: 30,
  },
  {
    id: 'wg-110',
    slug: 'merino-base-layer',
    name: 'Merino Base Layer',
    price: 89,
    category: 'outerwear',
    image: img('merino-base-layer'),
    tagline: 'Quarter-zip merino top that stays warm when wet.',
    description: 'Soft 200 g/m² merino wool that regulates temperature and resists odour across multi-day trips.',
    features: ['100% merino wool', 'Quarter zip', 'Flatlock seams', 'Odour resistant'],
    sizes: ['XS', 'S', 'M', 'L', 'XL'],
    color: 'Slate',
    rating: 4.9,
    reviewCount: 160,
    badge: 'Bestseller',
    stock: 35,
  },
  {
    id: 'wg-111',
    slug: 'thermal-beanie',
    name: 'Thermal Beanie',
    price: 39,
    category: 'accessories',
    image: img('thermal-beanie'),
    tagline: 'Chunky rib-knit beanie with a fleece lining.',
    description: 'A warm wool-blend beanie with a fleece headband and a classic pom-pom.',
    features: ['Wool blend', 'Fleece lining', 'Pom-pom', 'Woven label'],
    sizes: ['One size'],
    color: 'Ember Orange',
    rating: 4.7,
    reviewCount: 302,
    stock: 60,
  },
  {
    id: 'wg-112',
    slug: 'alpine-backpack',
    name: 'Alpine Backpack 30L',
    price: 189,
    category: 'accessories',
    image: img('alpine-backpack'),
    tagline: 'Avalanche-ready 30 L pack with ski carry.',
    description:
      'A dedicated avalanche tool pocket, diagonal and A-frame ski carry and back-panel access keep everything within reach on big touring days.',
    features: ['30 L capacity', 'Avalanche tool pocket', 'A-frame ski carry', 'Back-panel access'],
    sizes: ['One size'],
    color: 'Black / Orange',
    rating: 4.6,
    reviewCount: 52,
    badge: 'New',
    stock: 12,
  },
];

export interface OrderLine {
  productId: string;
  name: string;
  size: string;
  qty: number;
  price: number;
}

export interface Order {
  id: string;
  date: string;
  total: number;
  status: 'Paid' | 'Shipped' | 'Delivered' | 'Refunded';
  lines: OrderLine[];
}

export const PAST_ORDERS: Order[] = [
  {
    id: 'WG-10418',
    date: '2026-11-12',
    total: 258,
    status: 'Delivered',
    lines: [
      { productId: 'wg-105', name: 'Alpine Helmet', size: 'M', qty: 1, price: 179 },
      { productId: 'wg-111', name: 'Thermal Beanie', size: 'One size', qty: 2, price: 39 },
    ],
  },
  {
    id: 'WG-10307',
    date: '2026-11-03',
    total: 89,
    status: 'Delivered',
    lines: [{ productId: 'wg-110', name: 'Merino Base Layer', size: 'M', qty: 1, price: 89 }],
  },
  {
    id: 'WG-09981',
    date: '2026-10-21',
    total: 99,
    status: 'Refunded',
    lines: [{ productId: 'wg-104', name: 'Summit Gloves', size: 'L', qty: 1, price: 99 }],
  },
];

/** Demo customer so the checkout flow can be run in a couple of clicks. */
export const DEMO_CUSTOMER = {
  email: 'alex.morgan@example.com',
  firstName: 'Alex',
  lastName: 'Morgan',
  address: 'Maria-Theresien-Straße 18',
  city: 'Innsbruck',
  postcode: '6020',
  country: 'Austria',
};

export const FREE_SHIPPING_THRESHOLD = 200;
export const SHIPPING_FEE = 9.95;
