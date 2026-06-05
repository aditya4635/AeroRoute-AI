import { Router } from 'express';
import { calculateOptimalRoute } from '../controllers/RoutingController';

const router = Router();

// This binds the POST request specifically to your Zod-validated controller
router.post('/route', calculateOptimalRoute);

export default router;