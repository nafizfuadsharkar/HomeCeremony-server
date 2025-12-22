const express = require("express");
const cors = require("cors");
const app = express();
require("dotenv").config();
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const stripe = require("stripe")(process.env.STRIPE_SECRET);

const port = process.env.PORT || 3000;

const crypto = require("crypto");

const admin = require("firebase-admin");


const decoded = Buffer.from(process.env.FB_SERVICE_KEY, 'base64').toString('utf8')
const serviceAccount = JSON.parse(decoded);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

function generateTrackingId() {
  const prefix = "HOME"; // your brand prefix
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, ""); // YYYYMMDD
  const random = crypto.randomBytes(3).toString("hex").toUpperCase(); // 6-char random hex

  return `${prefix}-${date}-${random}`;
}

// middleware
app.use(express.json());
app.use(cors());

const verifyFBToken = async (req, res, next) => {
  const token = req.headers.authorization;

  if (!token) {
    return res.status(401).send({ message: "unauthorized access" });
  }

  try {
    const idToken = token.split(" ")[1];
    const decoded = await admin.auth().verifyIdToken(idToken);
    // console.log("decoded in the token", decoded);
    req.decoded_email = decoded.email;
    next();
  } catch (err) {
    return res.status(401).send({ message: "unauthorized access" });
  }
};

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.uhlwwqt.mongodb.net/?appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // Connect the client to the server	(optional starting in v4.7)
    await client.connect();

    const db = client.db("HomeCere_db");
    const decorsCollection = db.collection("decors");
    const paymentCollection = db.collection("payment");
    const userCollection = db.collection("users");
    const decoratorsCollection = db.collection("decorators");
    const trackingsCollection = db.collection("trackings");

    const verifyAdmin = async (req, res, next) => {
      const email = req.decoded_email;
      const query = { email };
      const user = await userCollection.findOne(query);

      if (!user || user.role !== "admin") {
        return res.status(403).send({ message: "forbidden access" });
      }

      next();
    };

    const logTracking = async (trackingId, status) => {
      const log = {
        trackingId,
        status,
        details: status.split("_").join(" "),
        createdAt: new Date(),
      };
      const result = await trackingsCollection.insertOne(log);
      return result;
    };

    // users related apis
    app.get("/users", verifyFBToken, async (req, res) => {
      const searchText = req.query.searchText;
      const query = {};

      if (searchText) {
        // query.displayName = {$regex: searchText, $options: 'i'}

        query.$or = [
          { displayName: { $regex: searchText, $options: "i" } },
          { email: { $regex: searchText, $options: "i" } },
        ];
      }

      const cursor = userCollection
        .find(query)
        .sort({ createdAt: -1 })
        .limit(5);
      const result = await cursor.toArray();
      res.send(result);
    });

    app.get("/users/:id", async (req, res) => {});

    app.get("/users/:email/role", async (req, res) => {
      const email = req.params.email;
      const query = { email };
      const user = await userCollection.findOne(query);
      res.send({ role: user?.role || "user" });
    });
    app.post("/users", async (req, res) => {
      const user = req.body;
      user.role = "user";
      user.createdAt = new Date();
      const email = user.email;
      const userExists = await userCollection.findOne({ email });

      if (userExists) {
        return res.send({ message: "user exists" });
      }

      const result = await userCollection.insertOne(user);
      res.send(result);
    });
    app.patch(
      "/users/:id/role",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const id = req.params.id;
        const roleInfo = req.body;
        const query = { _id: new ObjectId(id) };
        const updatedDoc = {
          $set: {
            role: roleInfo.role,
          },
        };
        const result = await userCollection.updateOne(query, updatedDoc);
        res.send(result);
      }
    );

    // decor api
    app.get("/decors", async (req, res) => {
      const query = {};
      const { email } = req.query;
      // /decor?email=''&
      if (email) {
        query.senderEmail = email;
      }

      // sort
      const options = { sort: { createdAt: -1 } };

      const cursor = decorsCollection.find(query, options);
      const result = await cursor.toArray();
      res.send(result);
    });

    // decorator for decor
    app.get("/decors/decorator", async (req, res) => {
      const { decoratorEmail, bookingStatus } = req.query;
      const query = {};

      if (decoratorEmail) {
        query.decoratorEmail = decoratorEmail;
      }

      // if (bookingStatus) {
      //   const statuses = bookingStatus.split(",");
      //   query.bookingStatus = { $in: statuses };
      // }

      if (bookingStatus !== "decor_booked") {
        // query.bookingStatus = {$in: ['driver_assigned', 'decorator_arriving']}
        query.bookingStatus = { $nin: ["decor_booked"] };
      } else {
        query.bookingStatus = bookingStatus;
      }

      const result = await decorsCollection.find(query).toArray();
      res.send(result);
    });

    // single decor
    app.get("/decors/:id", async (req, res) => {
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };
      const result = await decorsCollection.findOne(query);
      res.send(result);
    });

    app.get("/decors/booking-status/stats", async (req, res) => {
      const pipeline = [
        {
          $group: {
            _id: "$bookingStatus",
            count: { $sum: 1 },
          },
        },
        {
          $project: {
            status: "$_id",
            count: 1,
            // _id: 0
          },
        },
      ];
      const result = await decorsCollection.aggregate(pipeline).toArray();
      res.send(result);
    });

    app.delete("/decors/:id", async (req, res) => {
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };

      const result = await decorsCollection.deleteOne(query);
      res.send(result);
    });

    app.post("/decors", async (req, res) => {
      const decor = req.body;
      decor.createdAt = new Date();
      const result = await decorsCollection.insertOne(decor);
      res.send(result);
    });

    app.patch("/decors/:id", async (req, res) => {
      const { decoratorId, decoratorName, decoratorEmail, trackingId } =
        req.body;
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };

      const updatedDoc = {
        $set: {
          bookingStatus: "decorator_assigned",
          decoratorId: decoratorId,
          decoratorName: decoratorName,
          decoratorEmail: decoratorEmail,
        },
      };

      const result = await decorsCollection.updateOne(query, updatedDoc);

      // update decorator information
      const decoratorQuery = { _id: new ObjectId(decoratorId) };
      const decoratorUpdatedDoc = {
        $set: {
          workStatus: "in_process",
        },
      };
      const decoratorResult = await decoratorsCollection.updateOne(
        decoratorQuery,
        decoratorUpdatedDoc
      );

      //log
      logTracking(trackingId, "decorator_assigned");

      res.send(decoratorResult);
    });

    app.patch("/decors/:id/status", async (req, res) => {
      const { bookingStatus, decoratorId, trackingId } = req.body;

      const query = { _id: new ObjectId(req.params.id) };
      const updatedDoc = {
        $set: {
          bookingStatus: bookingStatus,
        },
      };

      if (bookingStatus === "decor_booked") {
        // update decorator information
        const decoratorQuery = { _id: new ObjectId(decoratorId) };
        const decoratorUpdatedDoc = {
          $set: {
            workStatus: "available",
          },
        };
        const decoratorResult = await decoratorsCollection.updateOne(
          decoratorQuery,
          decoratorUpdatedDoc
        );
      }

      const result = await decorsCollection.updateOne(query, updatedDoc);
      // log tracking
      logTracking(trackingId, bookingStatus);

      res.send(result);
    });

    // payment related apis
    app.post("/payment-checkout-session", async (req, res) => {
      const paymentInfo = req.body;
      const amount = parseInt(paymentInfo.cost) * 100;
      const session = await stripe.checkout.sessions.create({
        line_items: [
          {
            price_data: {
              currency: "usd",
              unit_amount: amount,
              product_data: {
                name: `Please pay for: ${paymentInfo.decorName}`,
              },
            },
            quantity: 1,
          },
        ],
        mode: "payment",
        metadata: {
          decorId: paymentInfo.decorId,
          trackingId: paymentInfo.trackingId,
        },
        customer_email: paymentInfo.senderEmail,
        success_url: `${process.env.SITE_DOMAIN}/dashboard/payment-success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${process.env.SITE_DOMAIN}/dashboard/payment-cancelled`,
      });

      res.send({ url: session.url });
    });

    // old
    app.post("/create-checkout-session", async (req, res) => {
      const paymentInfo = req.body;
      const amount = parseInt(paymentInfo.cost) * 100;

      const session = await stripe.checkout.sessions.create({
        line_items: [
          {
            price_data: {
              currency: "USD",
              unit_amount: amount,
              product_data: {
                name: paymentInfo.decorName,
              },
            },
            quantity: 1,
          },
        ],
        customer_email: paymentInfo.senderEmail,
        mode: "payment",
        metadata: {
          decorId: paymentInfo.decorId,
          decorName: paymentInfo.decorName,
        },
        success_url: `${process.env.SITE_DOMAIN}/dashboard/payment-success`,
        cancel_url: `${process.env.SITE_DOMAIN}/dashboard/payment-cancelled`,
      });

      console.log(session);
      res.send({ url: session.url });
    });

    app.patch("/payment-success", async (req, res) => {
      const sessionId = req.query.session_id;

      const session = await stripe.checkout.sessions.retrieve(sessionId);

      // console.log("session retrieve", session);

      const transactionId = session.payment_intent;
      const query = { transactionId: transactionId };

      const paymentExist = await paymentCollection.findOne(query);
      // console.log(paymentExist);
      if (paymentExist) {
        return res.send({
          message: "already exists",
          transactionId,
          trackingId: paymentExist.trackingId,
        });
      }

      const trackingId = session.metadata.trackingId;

      if (session.payment_status === "paid") {
        const id = session.metadata.decorId;
        const query = { _id: new ObjectId(id) };
        const update = {
          $set: {
            paymentStatus: "paid",
            bookingStatus: "pending-booking",
            trackingId: trackingId,
          },
        };

        const result = await decorsCollection.updateOne(query, update);

        const payment = {
          amount: session.amount_total / 100,
          currency: session.currency,
          customerEmail: session.customer_email,
          decorId: session.metadata.decorId,
          decorName: session.metadata.decorName,
          transactionId: session.payment_intent,
          paymentStatus: session.payment_status,
          paidAt: new Date(),
          trackingId: trackingId,
        };

        if (session.payment_status === "paid") {
          const resultPayment = await paymentCollection.insertOne(payment);

          logTracking(trackingId, "Paid for booking");

          res.send({
            success: true,
            modifyDecor: result,
            trackingId: trackingId,
            transactionId: session.payment_intent,
            paymentInfo: resultPayment,
          });
        }
      }

      res.send({ success: false });
    });

    // payment related apis
    app.get("/payments", verifyFBToken, async (req, res) => {
      const email = req.query.email;
      const query = {};

      if (email) {
        query.customerEmail = email;

        // check email address
        if (email !== req.decoded_email) {
          return res.status(403).send({ message: "forbidden access" });
        }
      }
      const cursor = paymentCollection.find(query).sort({ paidAt: -1 });
      const result = await cursor.toArray();
      res.send(result);
    });

    // decorators related apis
    app.get("/decorators", async (req, res) => {
      const { status, district, workStatus } = req.query;
      const query = {};

      if (status) {
        query.status = status;
      }
      if (district) {
        query.district = district;
      }
      if (workStatus) {
        query.workStatus = workStatus;
      }
      const cursor = decoratorsCollection.find(query);
      const result = await cursor.toArray();
      res.send(result);
    });

    app.get('/decorators/booking-per-day', async (req, res) => {
            const email = req.query.email;
            // aggregate on decor
            const pipeline = [
                {
                    $match: {
                        decoratorEmail: email,
                        bookingStatus: "decor_booked"
                    }
                },
                {
                    $lookup: {
                        from: "trackings",
                        localField: "trackingId",
                        foreignField: "trackingId",
                        as: "decor_trackings"
                    }
                },
                {
                    $unwind: "$decor_trackings"
                },
                {
                    $match: {
                        "decor_trackings.status": "decor_booked"
                    }
                },
                {
                    // convert timestamp to YYYY-MM-DD string
                    $addFields: {
                        bookingDay: {
                            $dateToString: {
                                format: "%Y-%m-%d",
                                date: "$decor_trackings.createdAt"
                            }
                        }
                    }
                },
                {
                    // group by date
                    $group: {
                        _id: "$bookingDay",
                        bookedCount: { $sum: 1 }
                    }
                }
            ];

            const result = await decorsCollection.aggregate(pipeline).toArray();
            res.send(result);
        })


    app.post("/decorators", async (req, res) => {
      const decorator = req.body;
      decorator.status = "pending";
      decorator.createdAt = new Date();

      const result = await decoratorsCollection.insertOne(decorator);
      res.send(result);
    });

    app.patch(
      "/decorators/:id",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const status = req.body.status;
        const id = req.params.id;
        const query = { _id: new ObjectId(id) };
        const updatedDoc = {
          $set: {
            status: status,
            workStatus: "available",
          },
        };

        const result = await decoratorsCollection.updateOne(query, updatedDoc);

        if (status === "approved") {
          const email = req.body.email;
          const userQuery = { email };
          const updateUser = {
            $set: {
              role: "decorator",
            },
          };
          const userResult = await userCollection.updateOne(
            userQuery,
            updateUser
          );
        }

        res.send(result);
      }
    );

    // tracking related apis
    app.get("/track/:trackingId/logs", async (req, res) => {
      const trackingId = req.params.trackingId;
      const query = { trackingId };
      const result = await trackingsCollection.find(query).toArray();
      res.send(result);
    });

    await client.db("admin").command({ ping: 1 });
    // console.log(
    //   "Pinged your deployment. You successfully connected to MongoDB!"
    // );
  } finally {
    // Ensures that the client will close when you finish/error
    // await client.close();
  }
}
run().catch(console.dir);

app.get("/", (req, res) => {
  res.send("zap is shifting shifting!");
});

app.listen(port, () => {
  // console.log(`Example app listening on port ${port}`);
});
