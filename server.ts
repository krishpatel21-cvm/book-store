import express from 'express';
import { createServer } from 'http';
import path from 'path';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import { initialProducts, initialSellers } from './src/data/seedData.js';
import { generateListingDetails } from './src/server/gemini.js';
import { ChatMessage, Product, User } from './src/types.js';

async function startServer() {
  const app = express();
  const PORT = 3000;
  const httpServer = createServer(app);

  app.use(express.json({ limit: '10mb' }));

  // In-memory persistent state (seeded on startup)
  let products: Product[] = [...initialProducts];
  let users: User[] = [...initialSellers];
  let wishlists: { userId: string; productId: string }[] = [
    { userId: 'seller-1', productId: 'prod-2' },
    { userId: 'seller-1', productId: 'prod-4' }
  ];
  let chatMessages: ChatMessage[] = [
    {
      id: 'msg-1',
      productId: 'prod-1',
      productTitle: 'Calculus: Early Transcendentals (9th Edition)',
      productPrice: 450,
      productImage: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&q=80&w=800',
      senderId: 'seller-2',
      senderName: 'Sophia Chen',
      senderAvatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&q=80&w=250',
      recipientId: 'seller-1',
      recipientName: 'Alex Rivera',
      message: 'Hi Alex! Is this calculus textbook still available for pickup at Library East today?',
      timestamp: new Date(Date.now() - 1000 * 60 * 30).toISOString()
    },
    {
      id: 'msg-2',
      productId: 'prod-1',
      productTitle: 'Calculus: Early Transcendentals (9th Edition)',
      productPrice: 450,
      productImage: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&q=80&w=800',
      senderId: 'seller-1',
      senderName: 'Alex Rivera',
      senderAvatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&q=80&w=250',
      recipientId: 'seller-2',
      recipientName: 'Sophia Chen',
      message: 'Yes! I can meet you by the main entrance around 3:00 PM if that works for you.',
      timestamp: new Date(Date.now() - 1000 * 60 * 25).toISOString()
    }
  ];

  // Setup WebSocket Server
  const wss = new WebSocketServer({ server: httpServer });

  function broadcast(event: string, payload: any) {
    const data = JSON.stringify({ event, payload });
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    });
  }

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ event: 'connected', message: 'Connected to BookSwap Realtime Network' }));

    ws.on('message', (message) => {
      try {
        const parsed = JSON.parse(message.toString());
        if (parsed.event === 'ping') {
          ws.send(JSON.stringify({ event: 'pong' }));
        }
      } catch (err) {
        console.error('WS Error:', err);
      }
    });
  });

  // REST API Routes

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', onlineListings: products.length, activeUsers: users.length });
  });

  // AUTH ROUTES
  app.post('/api/auth/register', (req, res) => {
    const { name, email, password, campus, phone, bio, avatar, role } = req.body;
    if (!name || !email) {
      return res.status(400).json({ error: 'Name and email are required.' });
    }

    const existing = users.find((u) => u.email.toLowerCase() === email.toLowerCase());
    if (existing) {
      return res.status(400).json({ error: 'An account with this email already exists.' });
    }

    const newUser: User = {
      id: `user-${Date.now()}`,
      name,
      email,
      avatar: avatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(name)}`,
      role: role || 'both',
      phone: phone || '+1 (555) 000-1234',
      campus: campus || 'Main Campus Union',
      bio: bio || 'BookSwap student member',
      rating: 5.0,
      reviewsCount: 0,
      joinedDate: 'Just now'
    };

    users.push(newUser);
    res.json({ user: newUser, token: `token-${newUser.id}` });
  });

  app.post('/api/auth/login', (req, res) => {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const user = users.find((u) => u.email.toLowerCase() === email.toLowerCase());
    if (!user) {
      // Auto-register convenience for quick demo login if user isn't found
      const defaultUser: User = {
        id: `user-${Date.now()}`,
        name: email.split('@')[0],
        email: email,
        avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(email)}`,
        role: 'both',
        phone: '+1 (555) 987-6543',
        campus: 'University Quad',
        bio: 'Avid reader & student seller',
        rating: 5.0,
        reviewsCount: 1,
        joinedDate: 'Jul 2026'
      };
      users.push(defaultUser);
      return res.json({ user: defaultUser, token: `token-${defaultUser.id}` });
    }

    res.json({ user, token: `token-${user.id}` });
  });

  // GET ALL PRODUCTS (with search, category, condition, sort filters)
  app.get('/api/products', (req, res) => {
    let result = [...products];

    const { search, category, condition, minPrice, maxPrice, sellerId, sort, status } = req.query;

    if (search) {
      const q = (search as string).toLowerCase();
      result = result.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.authorBrand.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q))
      );
    }

    if (category && category !== 'All') {
      result = result.filter((p) => p.category === category);
    }

    if (condition && condition !== 'All') {
      result = result.filter((p) => p.condition === condition);
    }

    if (sellerId) {
      result = result.filter((p) => p.sellerId === sellerId);
    }

    if (status) {
      result = result.filter((p) => p.status === status);
    }

    if (minPrice) {
      result = result.filter((p) => p.price >= Number(minPrice));
    }

    if (maxPrice) {
      result = result.filter((p) => p.price <= Number(maxPrice));
    }

    // Sorting
    if (sort === 'price_asc') {
      result.sort((a, b) => a.price - b.price);
    } else if (sort === 'price_desc') {
      result.sort((a, b) => b.price - a.price);
    } else if (sort === 'popular') {
      result.sort((a, b) => b.viewsCount - a.viewsCount);
    } else {
      // Default: newest
      result.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }

    res.json(result);
  });

  // GET SINGLE PRODUCT DETAIL
  app.get('/api/products/:id', (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Increment view count
    product.viewsCount += 1;
    res.json(product);
  });

  // CREATE NEW PRODUCT LISTING
  app.post('/api/products', (req, res) => {
    const {
      title,
      authorBrand,
      category,
      condition,
      price,
      originalPrice,
      description,
      images,
      sellerId,
      sellerName,
      sellerAvatar,
      sellerEmail,
      sellerPhone,
      campus,
      tags,
      isbnOrModel
    } = req.body;

    if (!title || !price || !category) {
      return res.status(400).json({ error: 'Title, price, and category are required fields.' });
    }

    const defaultImages = [
      category === 'Textbooks' || category === 'Fiction' || category === 'Non-Fiction' || category === 'Exam Prep'
        ? 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&q=80&w=800'
        : 'https://images.unsplash.com/photo-1580582932707-520aed937b7b?auto=format&fit=crop&q=80&w=800'
    ];

    const newProduct: Product = {
      id: `prod-${Date.now()}`,
      title,
      authorBrand: authorBrand || 'Campus Seller',
      category: category || 'Textbooks',
      condition: condition || 'Very Good',
      price: Number(price),
      originalPrice: originalPrice ? Number(originalPrice) : undefined,
      description: description || 'Used student book/essential item in good functional condition.',
      images: images && images.length > 0 ? images : defaultImages,
      sellerId: sellerId || 'seller-1',
      sellerName: sellerName || 'Alex Rivera',
      sellerAvatar: sellerAvatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&q=80&w=250',
      sellerEmail: sellerEmail || 'alex.r@university.edu',
      sellerPhone: sellerPhone || '+1 (555) 234-5678',
      campus: campus || 'Library West Entrance',
      status: 'available',
      createdAt: new Date().toISOString(),
      viewsCount: 1,
      wishlistCount: 0,
      tags: tags || [category, condition],
      isbnOrModel: isbnOrModel || ''
    };

    products.unshift(newProduct);

    // Broadcast live WS event
    broadcast('product_added', newProduct);

    res.status(201).json(newProduct);
  });

  // UPDATE PRODUCT STATUS / DETAILS
  app.put('/api/products/:id', (req, res) => {
    const productIndex = products.findIndex((p) => p.id === req.params.id);
    if (productIndex === -1) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const updated = { ...products[productIndex], ...req.body };
    products[productIndex] = updated;

    broadcast('product_updated', updated);
    res.json(updated);
  });

  // DELETE PRODUCT LISTING
  app.delete('/api/products/:id', (req, res) => {
    const productId = req.params.id;
    products = products.filter((p) => p.id !== productId);
    broadcast('product_deleted', { id: productId });
    res.json({ success: true, message: 'Listing removed successfully' });
  });

  // SELLER DETAIL ROUTE
  app.get('/api/sellers/:id', (req, res) => {
    const seller = users.find((u) => u.id === req.params.id);
    if (!seller) {
      return res.status(404).json({ error: 'Seller profile not found' });
    }

    const sellerProducts = products.filter((p) => p.sellerId === req.params.id);
    res.json({
      seller,
      products: sellerProducts,
      activeListingsCount: sellerProducts.filter((p) => p.status === 'available').length,
      soldCount: sellerProducts.filter((p) => p.status === 'sold').length
    });
  });

  // WISHLIST ROUTES
  app.get('/api/wishlist', (req, res) => {
    const { userId } = req.query;
    if (!userId) {
      return res.json([]);
    }

    const userWishlistIds = wishlists.filter((w) => w.userId === userId).map((w) => w.productId);
    const wishlistProducts = products.filter((p) => userWishlistIds.includes(p.id));
    res.json(wishlistProducts);
  });

  app.post('/api/wishlist/toggle', (req, res) => {
    const { userId, productId } = req.body;
    if (!userId || !productId) {
      return res.status(400).json({ error: 'userId and productId required' });
    }

    const existingIndex = wishlists.findIndex((w) => w.userId === userId && w.productId === productId);
    let isWishlisted = false;

    const product = products.find((p) => p.id === productId);

    if (existingIndex >= 0) {
      wishlists.splice(existingIndex, 1);
      if (product && product.wishlistCount > 0) product.wishlistCount -= 1;
      isWishlisted = false;
    } else {
      wishlists.push({ userId, productId });
      if (product) product.wishlistCount += 1;
      isWishlisted = true;
    }

    res.json({ isWishlisted, productId, wishlistCount: product ? product.wishlistCount : 0 });
  });

  // REALTIME MESSAGES/CHAT ROUTES
  app.get('/api/messages/:productId', (req, res) => {
    const { productId } = req.params;
    const { userId } = req.query;

    let filtered = chatMessages.filter((m) => m.productId === productId);
    if (userId) {
      filtered = filtered.filter((m) => m.senderId === userId || m.recipientId === userId);
    }

    res.json(filtered);
  });

  app.get('/api/messages-user/:userId', (req, res) => {
    const { userId } = req.params;
    const userMsgs = chatMessages.filter((m) => m.senderId === userId || m.recipientId === userId);
    res.json(userMsgs);
  });

  app.post('/api/messages', (req, res) => {
    const {
      productId,
      productTitle,
      productPrice,
      productImage,
      senderId,
      senderName,
      senderAvatar,
      recipientId,
      recipientName,
      message,
      offerPrice
    } = req.body;

    if (!productId || !senderId || !message) {
      return res.status(400).json({ error: 'productId, senderId, and message are required' });
    }

    const newMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      productId,
      productTitle: productTitle || 'Item',
      productPrice: productPrice || 0,
      productImage: productImage || '',
      senderId,
      senderName: senderName || 'User',
      senderAvatar: senderAvatar || '',
      recipientId: recipientId || 'seller-1',
      recipientName: recipientName || 'Seller',
      message,
      timestamp: new Date().toISOString(),
      offerPrice: offerPrice ? Number(offerPrice) : undefined
    };

    chatMessages.push(newMsg);

    // Broadcast chat update to websocket
    broadcast('chat_message', newMsg);

    res.status(201).json(newMsg);
  });

  // GEMINI AI GENERATE LISTING ASSIST
  app.post('/api/gemini/generate-listing', async (req, res) => {
    try {
      const { title, category, condition } = req.body;
      if (!title) {
        return res.status(400).json({ error: 'Item title is required.' });
      }

      const aiData = await generateListingDetails(title, category || 'Textbooks', condition || 'Very Good');
      res.json(aiData);
    } catch (error: any) {
      console.error('Gemini API Error:', error);
      res.status(500).json({
        error: error.message || 'Failed to generate listing assistance with Gemini AI.'
      });
    }
  });

  // Vite middleware or Static Server
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 BookSwap Server running on http://localhost:${PORT}`);
  });
}

startServer();