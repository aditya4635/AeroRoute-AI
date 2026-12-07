import express from 'express';
import cors from 'cors';
import routingRoutes from './routes/routingRoutes';

const app = express();

// Allow requests from the frontend
app.use(cors({
    origin: [
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        process.env.FRONTEND_URL || '',
    ].filter(Boolean),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    credentials: false,
}));

app.use(express.json());

// Basic route to check if the server is up
app.get('/', (_req, res) => {
    res.status(200).send('AeroRoute AI Backend is running. Access the API gateway at /api/v1 or check health at /api/health.');
});

// Health check endpoint
app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'healthy', service: 'AeroRoute API' });
});

// Proxy for OSRM to avoid CORS issues in the browser
app.post('/api/v1/osrm-proxy', async (req, res) => {
    try {
        const { coordinates } = req.body as { coordinates: number[][] };

        if (!coordinates || coordinates.length < 2) {
            res.status(400).json({ error: 'Need at least 2 coordinate pairs.' });
            return;
        }

        // Build a single OSRM request with ALL waypoints instead of per-segment
        const waypointString = coordinates
            .map((c: number[]) => `${c[0]},${c[1]}`)
            .join(';');

        const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${waypointString}?overview=full&geometries=geojson`;

        const osrmResponse = await fetch(osrmUrl, {
            headers: {
                'User-Agent': 'AeroRoute-AI/1.0 (+https://github.com/aditya4635/AeroRoute-AI)',
                'Accept': 'application/json',
            },
            signal: AbortSignal.timeout(10_000),
        });
        if (!osrmResponse.ok) {
            res.status(502).json({ error: `OSRM upstream returned ${osrmResponse.status}.` });
            return;
        }
        const osrmData = await osrmResponse.json();

        res.status(200).json(osrmData);
    } catch (err: unknown) {
        console.error('[OSRM Proxy] Error:', err);
        res.status(500).json({ error: 'OSRM proxy request failed.' });
    }
});

// Register routes
app.use('/api/v1', routingRoutes);

// Start server
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
    console.log(`Backend is running on port ${PORT}`);
});