import { COLLECTIONS } from './db.js';

export const COLLECTION_SCHEMAS = {
  [COLLECTIONS.USERS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['name', 'email', 'auth_provider', 'role'],
        properties: {
          name: { bsonType: 'string', minLength: 1, maxLength: 120 },
          email: { bsonType: 'string', minLength: 3, maxLength: 190 },
          password_hash: { bsonType: ['string', 'null'] },
          google_id: { bsonType: ['string', 'null'] },
          avatar_url: { bsonType: ['string', 'null'] },
          avatar_public_id: { bsonType: ['string', 'null'] },
          auth_provider: { enum: ['local', 'google'] },
          phone_encrypted: { bsonType: ['string', 'null'] },
          address_encrypted: { bsonType: ['string', 'null'] },
          role: { enum: ['customer', 'admin'] },
        },
      },
    },
    indexes: [
      { key: { email: 1 }, unique: true },
      {
        key: { google_id: 1 },
        unique: true,
        partialFilterExpression: { google_id: { $type: 'string' } },
      },
    ],
  },

  [COLLECTIONS.CATEGORIES]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['slug', 'name', 'tint'],
        properties: {
          slug: { bsonType: 'string', minLength: 2, maxLength: 80 },
          name: { bsonType: 'string', minLength: 2, maxLength: 100 },
          tint: { bsonType: 'string', maxLength: 50 },
          description: { bsonType: ['string', 'null'], maxLength: 255 },
          image_url: { bsonType: ['string', 'null'], maxLength: 500 },
        },
      },
    },
    indexes: [{ key: { slug: 1 }, unique: true }],
  },

  [COLLECTIONS.PRODUCTS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['sku', 'name', 'category_slug', 'age_group', 'price', 'mrp', 'stock'],
        properties: {
          sku: { bsonType: 'string', minLength: 2, maxLength: 64 },
          name: { bsonType: 'string', minLength: 2, maxLength: 180 },
          category_slug: { bsonType: 'string', minLength: 2, maxLength: 80 },
          age_group: { bsonType: 'string', minLength: 2, maxLength: 50 },
          description: { bsonType: ['string', 'null'] },
          price: { bsonType: 'number', minimum: 0, exclusiveMinimum: true },
          mrp: { bsonType: 'number', minimum: 0, exclusiveMinimum: true },
          stock: { bsonType: 'number', minimum: 0 },
          tint: { bsonType: 'string', maxLength: 50 },
          image_url: { bsonType: ['string', 'null'] },
          images: {
            bsonType: 'array',
            maxItems: 10,
            items: { bsonType: 'string' },
          },
          rating: { bsonType: 'number', minimum: 0, maximum: 5 },
          reviews_count: { bsonType: 'number', minimum: 0 },
        },
      },
    },
    indexes: [
      { key: { sku: 1 }, unique: true },
      { key: { category_slug: 1, stock: 1 } },
    ],
  },

  [COLLECTIONS.ORDERS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: [
          'order_number',
          'user_id',
          'shipping_address_encrypted',
          'phone_encrypted',
          'subtotal',
          'shipping_fee',
          'total',
          'status',
          'items',
        ],
        properties: {
          order_number: { bsonType: 'string', minLength: 3, maxLength: 40 },
          user_id: { bsonType: 'objectId' },
          shipping_address_encrypted: { bsonType: 'string' },
          phone_encrypted: { bsonType: 'string' },
          subtotal: { bsonType: 'number', minimum: 0 },
          discount_amount: { bsonType: 'number', minimum: 0 },
          coupon_code: { bsonType: ['string', 'null'] },
          shipping_fee: { bsonType: 'number', minimum: 0 },
          total: { bsonType: 'number', minimum: 0 },
          status: { enum: ['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled'] },
          items: {
            bsonType: 'array',
            minItems: 1,
            maxItems: 50,
            items: {
              bsonType: 'object',
              required: ['product_id', 'name', 'quantity', 'unit_price'],
              properties: {
                product_id: { bsonType: 'objectId' },
                name: { bsonType: 'string' },
                quantity: { bsonType: 'number', minimum: 1 },
                unit_price: { bsonType: 'number', minimum: 0 },
              },
            },
          },
        },
      },
    },
    indexes: [
      { key: { order_number: 1 }, unique: true },
      { key: { user_id: 1, _id: -1 } },
      { key: { status: 1 } },
      { key: { 'items.product_id': 1 } },
    ],
  },

  [COLLECTIONS.NEWSLETTER_SUBSCRIBERS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['email'],
        properties: {
          email: { bsonType: 'string', minLength: 3, maxLength: 190 },
        },
      },
    },
    indexes: [{ key: { email: 1 }, unique: true }],
  },

  [COLLECTIONS.CONTACT_MESSAGES]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['name', 'email', 'subject', 'message', 'status'],
        properties: {
          name: { bsonType: 'string', minLength: 1, maxLength: 120 },
          email: { bsonType: 'string', minLength: 3, maxLength: 190 },
          phone_encrypted: { bsonType: ['string', 'null'] },
          subject: { bsonType: 'string', minLength: 1, maxLength: 180 },
          message: { bsonType: 'string', minLength: 1 },
          status: { enum: ['New', 'Replied', 'Closed'] },
        },
      },
    },
    indexes: [],
  },

  [COLLECTIONS.OFFERS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['badge', 'code', 'title', 'discount_percent', 'is_active'],
        properties: {
          badge: { bsonType: 'string', maxLength: 60 },
          code: { bsonType: 'string', minLength: 2, maxLength: 40 },
          title: { bsonType: 'string', minLength: 2, maxLength: 140 },
          description: { bsonType: ['string', 'null'], maxLength: 255 },
          discount_percent: { bsonType: 'number', minimum: 1, maximum: 90 },
          is_active: { bsonType: 'bool' },
        },
      },
    },
    indexes: [
      { key: { code: 1 }, unique: true },
      { key: { is_active: 1 } },
    ],
  },

  [COLLECTIONS.TESTIMONIALS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['author_name', 'initials', 'rating', 'quote'],
        properties: {
          author_name: { bsonType: 'string', maxLength: 100 },
          initials: { bsonType: 'string', maxLength: 5 },
          rating: { bsonType: 'number', minimum: 1, maximum: 5 },
          quote: { bsonType: 'string' },
        },
      },
    },
    indexes: [],
  },

  [COLLECTIONS.STORE_SETTINGS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['setting_key', 'setting_value'],
        properties: {
          setting_key: { bsonType: 'string', minLength: 1, maxLength: 80 },
          setting_value: { bsonType: 'string', maxLength: 500 },
        },
      },
    },
    indexes: [{ key: { setting_key: 1 }, unique: true }],
  },

  [COLLECTIONS.MEDIA_ASSETS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['provider', 'public_id', 'url', 'file_name', 'mime_type', 'size_bytes'],
        properties: {
          provider: { bsonType: 'string', maxLength: 40 },
          public_id: { bsonType: 'string', maxLength: 255 },
          url: { bsonType: 'string', maxLength: 500 },
          file_name: { bsonType: 'string', maxLength: 255 },
          mime_type: { bsonType: 'string', maxLength: 100 },
          size_bytes: { bsonType: 'number', minimum: 0 },
        },
      },
    },
    indexes: [{ key: { public_id: 1 }, unique: true }],
  },

  [COLLECTIONS.AGE_GROUPS]: {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['slug', 'query', 'title'],
        properties: {
          slug: { bsonType: 'string', minLength: 2, maxLength: 60 },
          query: { bsonType: 'string', minLength: 1, maxLength: 60 },
          title: { bsonType: 'string', minLength: 2, maxLength: 100 },
          subtitle: { bsonType: ['string', 'null'], maxLength: 160 },
          bg_class: { bsonType: ['string', 'null'], maxLength: 60 },
          image_url: { bsonType: ['string', 'null'], maxLength: 500 },
          sort_order: { bsonType: 'number' },
        },
      },
    },
    indexes: [{ key: { slug: 1 }, unique: true }],
  },
};
