export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      admin_actions: {
        Row: {
          action: string;
          admin_id: string;
          created_at: string;
          id: string;
          payload: NonNullable<Json>;
          target_id: string;
          target_type: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          admin_id: string;
          created_at?: string;
          id?: string;
          payload?: NonNullable<Json>;
          target_id: string;
          target_type: string;
        };
        Update: {
          action?: string;
          admin_id?: string;
          created_at?: string;
          id?: string;
          payload?: NonNullable<Json>;
          target_id?: string;
          target_type?: string;
        };
        Relationships: [
          {
            foreignKeyName: "admin_actions_admin_id_fkey";
            columns: ["admin_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      ai_requests: {
        Row: {
          created_at: string;
          feature: string;
          id: string;
          prompt: string;
          response: string | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          feature: string;
          id?: string;
          prompt: string;
          response?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          feature?: string;
          id?: string;
          prompt?: string;
          response?: string | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ai_requests_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      appeals: {
        Row: {
          action_ref: string;
          created_at: string;
          deadline_at: string;
          decided_at: string | null;
          decision: string | null;
          evidence: string | null;
          id: string;
          reason: string;
          sla_decided_at: string;
          status: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          action_ref: string;
          created_at?: string;
          deadline_at: string;
          decided_at?: string | null;
          decision?: string | null;
          evidence?: string | null;
          id?: string;
          reason: string;
          sla_decided_at: string;
          status?: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          action_ref?: string;
          created_at?: string;
          deadline_at?: string;
          decided_at?: string | null;
          decision?: string | null;
          evidence?: string | null;
          id?: string;
          reason?: string;
          sla_decided_at?: string;
          status?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "appeals_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      campaign_assets: {
        Row: {
          campaign_id: string;
          created_at: string;
          file_name: string | null;
          file_url: string;
          id: string;
          source: string;
          type: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          campaign_id: string;
          created_at?: string;
          file_name?: string | null;
          file_url: string;
          id?: string;
          source: string;
          type: string;
          updated_at?: string;
        };
        Update: {
          campaign_id?: string;
          created_at?: string;
          file_name?: string | null;
          file_url?: string;
          id?: string;
          source?: string;
          type?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "campaign_assets_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
        ];
      };
      campaign_briefs: {
        Row: {
          brief_detail: string | null;
          campaign_id: string;
          content_angle: string | null;
          created_at: string;
          cta: string | null;
          do_and_dont: Json | null;
          generated_by_ai: boolean;
          id: string;
          materials: NonNullable<Json>;
          objective: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          brief_detail?: string | null;
          campaign_id: string;
          content_angle?: string | null;
          created_at?: string;
          cta?: string | null;
          do_and_dont?: Json | null;
          generated_by_ai?: boolean;
          id?: string;
          materials?: NonNullable<Json>;
          objective?: string | null;
          updated_at?: string;
        };
        Update: {
          brief_detail?: string | null;
          campaign_id?: string;
          content_angle?: string | null;
          created_at?: string;
          cta?: string | null;
          do_and_dont?: Json | null;
          generated_by_ai?: boolean;
          id?: string;
          materials?: NonNullable<Json>;
          objective?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "campaign_briefs_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: true;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
        ];
      };
      campaign_claims: {
        Row: {
          campaign_id: string;
          claimed_at: string;
          created_at: string;
          creator_id: string;
          id: string;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          campaign_id: string;
          claimed_at?: string;
          created_at?: string;
          creator_id: string;
          id?: string;
          status?: string;
          updated_at?: string;
        };
        Update: {
          campaign_id?: string;
          claimed_at?: string;
          created_at?: string;
          creator_id?: string;
          id?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "campaign_claims_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaign_claims_creator_id_fkey";
            columns: ["creator_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      campaign_submissions: {
        Row: {
          ai_disclosed: boolean;
          ai_generated: boolean;
          campaign_id: string;
          caption: string | null;
          claim_id: string;
          created_at: string;
          creator_credit: string | null;
          creator_id: string;
          engagement: number | null;
          fraud_score: number | null;
          fraud_status: string | null;
          id: string;
          platform: string;
          post_url: string;
          review_notes: string | null;
          status: string;
          updated_at: string;
          views: number;
          views_captured_at: string | null;
          views_count: number | null;
          views_final: boolean;
          views_source: string | null;
        };
        ComputedFields: never;
        Insert: {
          ai_disclosed?: boolean;
          ai_generated?: boolean;
          campaign_id: string;
          caption?: string | null;
          claim_id: string;
          created_at?: string;
          creator_credit?: string | null;
          creator_id: string;
          engagement?: number | null;
          fraud_score?: number | null;
          fraud_status?: string | null;
          id?: string;
          platform: string;
          post_url: string;
          review_notes?: string | null;
          status?: string;
          updated_at?: string;
          views?: number;
          views_captured_at?: string | null;
          views_count?: number | null;
          views_final?: boolean;
          views_source?: string | null;
        };
        Update: {
          ai_disclosed?: boolean;
          ai_generated?: boolean;
          campaign_id?: string;
          caption?: string | null;
          claim_id?: string;
          created_at?: string;
          creator_credit?: string | null;
          creator_id?: string;
          engagement?: number | null;
          fraud_score?: number | null;
          fraud_status?: string | null;
          id?: string;
          platform?: string;
          post_url?: string;
          review_notes?: string | null;
          status?: string;
          updated_at?: string;
          views?: number;
          views_captured_at?: string | null;
          views_count?: number | null;
          views_final?: boolean;
          views_source?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "campaign_submissions_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaign_submissions_claim_id_fkey";
            columns: ["claim_id"];
            isOneToOne: true;
            referencedRelation: "campaign_claims";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaign_submissions_creator_id_fkey";
            columns: ["creator_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      campaigns: {
        Row: {
          budget: number;
          category: string;
          claim_limit: number;
          created_at: string;
          description: string | null;
          id: string;
          platforms: string[];
          published_at: string | null;
          remaining_budget: number;
          reward_per_1000_views: number;
          spent_amount: number;
          status: string;
          submission_days: number;
          thumbnail_url: string;
          title: string;
          total_claims: number;
          type: string;
          umkm_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          budget?: number;
          category: string;
          claim_limit?: number;
          created_at?: string;
          description?: string | null;
          id?: string;
          platforms?: string[];
          published_at?: string | null;
          remaining_budget?: number;
          reward_per_1000_views?: number;
          spent_amount?: number;
          status?: string;
          submission_days?: number;
          thumbnail_url?: string;
          title: string;
          total_claims?: number;
          type: string;
          umkm_id: string;
          updated_at?: string;
        };
        Update: {
          budget?: number;
          category?: string;
          claim_limit?: number;
          created_at?: string;
          description?: string | null;
          id?: string;
          platforms?: string[];
          published_at?: string | null;
          remaining_budget?: number;
          reward_per_1000_views?: number;
          spent_amount?: number;
          status?: string;
          submission_days?: number;
          thumbnail_url?: string;
          title?: string;
          total_claims?: number;
          type?: string;
          umkm_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "campaigns_umkm_id_fkey";
            columns: ["umkm_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      conversations: {
        Row: {
          created_at: string;
          creator_archived: boolean;
          creator_id: string;
          id: string;
          is_archived: boolean;
          last_message: string | null;
          last_message_at: string | null;
          offer_id: string | null;
          umkm_archived: boolean;
          umkm_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          creator_archived?: boolean;
          creator_id: string;
          id?: string;
          is_archived?: boolean;
          last_message?: string | null;
          last_message_at?: string | null;
          offer_id?: string | null;
          umkm_archived?: boolean;
          umkm_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          creator_archived?: boolean;
          creator_id?: string;
          id?: string;
          is_archived?: boolean;
          last_message?: string | null;
          last_message_at?: string | null;
          offer_id?: string | null;
          umkm_archived?: boolean;
          umkm_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "conversations_creator_id_fkey";
            columns: ["creator_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "conversations_offer_id_fkey";
            columns: ["offer_id"];
            isOneToOne: false;
            referencedRelation: "offers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "conversations_umkm_id_fkey";
            columns: ["umkm_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      creator_portfolios: {
        Row: {
          created_at: string;
          creator_id: string;
          description: string | null;
          id: string;
          portfolio_url: string | null;
          thumbnail_url: string | null;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          creator_id: string;
          description?: string | null;
          id?: string;
          portfolio_url?: string | null;
          thumbnail_url?: string | null;
          title: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          creator_id?: string;
          description?: string | null;
          id?: string;
          portfolio_url?: string | null;
          thumbnail_url?: string | null;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "creator_portfolios_creator_id_fkey";
            columns: ["creator_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      creator_profiles: {
        Row: {
          avatar_url: string | null;
          banner_url: string | null;
          bio: string | null;
          city: string | null;
          created_at: string;
          display_name: string;
          id: string;
          is_profile_completed: boolean;
          niche: string | null;
          rating: number;
          total_followers: number;
          total_orders: number;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          avatar_url?: string | null;
          banner_url?: string | null;
          bio?: string | null;
          city?: string | null;
          created_at?: string;
          display_name: string;
          id?: string;
          is_profile_completed?: boolean;
          niche?: string | null;
          rating?: number;
          total_followers?: number;
          total_orders?: number;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          avatar_url?: string | null;
          banner_url?: string | null;
          bio?: string | null;
          city?: string | null;
          created_at?: string;
          display_name?: string;
          id?: string;
          is_profile_completed?: boolean;
          niche?: string | null;
          rating?: number;
          total_followers?: number;
          total_orders?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "creator_profiles_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      creator_social_accounts: {
        Row: {
          created_at: string;
          creator_id: string;
          engagement_rate: number;
          followers: number;
          id: string;
          platform: string;
          updated_at: string;
          username: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          creator_id: string;
          engagement_rate?: number;
          followers?: number;
          id?: string;
          platform: string;
          updated_at?: string;
          username: string;
        };
        Update: {
          created_at?: string;
          creator_id?: string;
          engagement_rate?: number;
          followers?: number;
          id?: string;
          platform?: string;
          updated_at?: string;
          username?: string;
        };
        Relationships: [
          {
            foreignKeyName: "creator_social_accounts_creator_id_fkey";
            columns: ["creator_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      deliverables: {
        Row: {
          ai_generated: boolean;
          created_at: string;
          creator_credit: string | null;
          file_id: string | null;
          file_url: string;
          id: string;
          notes: string | null;
          order_id: string;
          source: string;
          status: string;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          ai_generated?: boolean;
          created_at?: string;
          creator_credit?: string | null;
          file_id?: string | null;
          file_url: string;
          id?: string;
          notes?: string | null;
          order_id: string;
          source: string;
          status?: string;
          updated_at?: string;
          version?: number;
        };
        Update: {
          ai_generated?: boolean;
          created_at?: string;
          creator_credit?: string | null;
          file_id?: string | null;
          file_url?: string;
          id?: string;
          notes?: string | null;
          order_id?: string;
          source?: string;
          status?: string;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "deliverables_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
        ];
      };
      escrows: {
        Row: {
          amount: number;
          created_at: string;
          fee_rate: number;
          id: string;
          order_id: string;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount?: number;
          created_at?: string;
          fee_rate?: number;
          id?: string;
          order_id: string;
          status?: string;
          updated_at?: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          fee_rate?: number;
          id?: string;
          order_id?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "escrows_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: true;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
        ];
      };
      fraud_checks: {
        Row: {
          created_at: string;
          id: string;
          reason: string | null;
          result: string;
          score: number;
          submission_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          reason?: string | null;
          result: string;
          score: number;
          submission_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          reason?: string | null;
          result?: string;
          score?: number;
          submission_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "fraud_checks_submission_id_fkey";
            columns: ["submission_id"];
            isOneToOne: false;
            referencedRelation: "campaign_submissions";
            referencedColumns: ["id"];
          },
        ];
      };
      legacy_user_map: {
        Row: {
          legacy_user_id: string;
          legacy_users_row_id: string | null;
          migrated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          legacy_user_id: string;
          legacy_users_row_id?: string | null;
          migrated_at?: string;
          user_id: string;
        };
        Update: {
          legacy_user_id?: string;
          legacy_users_row_id?: string | null;
          migrated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      messages: {
        Row: {
          content: string | null;
          conversation_id: string;
          created_at: string;
          id: string;
          message_type: string;
          offer_id: string | null;
          read_at: string | null;
          sender_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          content?: string | null;
          conversation_id: string;
          created_at?: string;
          id?: string;
          message_type?: string;
          offer_id?: string | null;
          read_at?: string | null;
          sender_id: string;
          updated_at?: string;
        };
        Update: {
          content?: string | null;
          conversation_id?: string;
          created_at?: string;
          id?: string;
          message_type?: string;
          offer_id?: string | null;
          read_at?: string | null;
          sender_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "messages_conversation_id_fkey";
            columns: ["conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "messages_offer_id_fkey";
            columns: ["offer_id"];
            isOneToOne: false;
            referencedRelation: "offers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "messages_sender_id_fkey";
            columns: ["sender_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      notifications: {
        Row: {
          created_at: string;
          id: string;
          is_read: boolean;
          message: string;
          title: string;
          type: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          is_read?: boolean;
          message: string;
          title: string;
          type: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          is_read?: boolean;
          message?: string;
          title?: string;
          type?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notifications_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      offers: {
        Row: {
          conversation_id: string;
          created_at: string;
          creator_id: string;
          deadline: string;
          description: string | null;
          id: string;
          package_id: string | null;
          package_name_snapshot: string | null;
          package_price_snapshot: number | null;
          price: number;
          revision_limit: number;
          status: string;
          title: string;
          umkm_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          conversation_id: string;
          created_at?: string;
          creator_id: string;
          deadline: string;
          description?: string | null;
          id?: string;
          package_id?: string | null;
          package_name_snapshot?: string | null;
          package_price_snapshot?: number | null;
          price?: number;
          revision_limit?: number;
          status?: string;
          title: string;
          umkm_id: string;
          updated_at?: string;
        };
        Update: {
          conversation_id?: string;
          created_at?: string;
          creator_id?: string;
          deadline?: string;
          description?: string | null;
          id?: string;
          package_id?: string | null;
          package_name_snapshot?: string | null;
          package_price_snapshot?: number | null;
          price?: number;
          revision_limit?: number;
          status?: string;
          title?: string;
          umkm_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "offers_conversation_id_fkey";
            columns: ["conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "offers_creator_id_fkey";
            columns: ["creator_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "offers_package_id_fkey";
            columns: ["package_id"];
            isOneToOne: false;
            referencedRelation: "rate_card_packages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "offers_umkm_id_fkey";
            columns: ["umkm_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      orders: {
        Row: {
          amount: number;
          auto_approved: boolean;
          created_at: string;
          creator_id: string;
          id: string;
          offer_id: string | null;
          package_id: string | null;
          package_name_snapshot: string | null;
          package_price_snapshot: number | null;
          reminder_sent_at: string | null;
          review_deadline_at: string | null;
          revision_count: number;
          revision_limit: number;
          status: string;
          umkm_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount?: number;
          auto_approved?: boolean;
          created_at?: string;
          creator_id: string;
          id?: string;
          offer_id?: string | null;
          package_id?: string | null;
          package_name_snapshot?: string | null;
          package_price_snapshot?: number | null;
          reminder_sent_at?: string | null;
          review_deadline_at?: string | null;
          revision_count?: number;
          revision_limit?: number;
          status?: string;
          umkm_id: string;
          updated_at?: string;
        };
        Update: {
          amount?: number;
          auto_approved?: boolean;
          created_at?: string;
          creator_id?: string;
          id?: string;
          offer_id?: string | null;
          package_id?: string | null;
          package_name_snapshot?: string | null;
          package_price_snapshot?: number | null;
          reminder_sent_at?: string | null;
          review_deadline_at?: string | null;
          revision_count?: number;
          revision_limit?: number;
          status?: string;
          umkm_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "orders_creator_id_fkey";
            columns: ["creator_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_offer_id_fkey";
            columns: ["offer_id"];
            isOneToOne: true;
            referencedRelation: "offers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_package_id_fkey";
            columns: ["package_id"];
            isOneToOne: false;
            referencedRelation: "rate_card_packages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_umkm_id_fkey";
            columns: ["umkm_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      otp_rate_limits: {
        Row: {
          count: number;
          created_at: string;
          email: string;
          id: string;
          ip: string;
          key: string;
          updated_at: string;
          window_start: string;
        };
        ComputedFields: never;
        Insert: {
          count?: number;
          created_at?: string;
          email: string;
          id?: string;
          ip: string;
          key: string;
          updated_at?: string;
          window_start: string;
        };
        Update: {
          count?: number;
          created_at?: string;
          email?: string;
          id?: string;
          ip?: string;
          key?: string;
          updated_at?: string;
          window_start?: string;
        };
        Relationships: [];
      };
      payment_events: {
        Row: {
          created_at: string;
          fraud_status: string | null;
          gateway_reference: string;
          gross_amount: number | null;
          id: string;
          kind: string;
          payload: NonNullable<Json>;
          payment_id: string | null;
          status_code: string | null;
          transaction_status: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          fraud_status?: string | null;
          gateway_reference: string;
          gross_amount?: number | null;
          id?: string;
          kind: string;
          payload?: NonNullable<Json>;
          payment_id?: string | null;
          status_code?: string | null;
          transaction_status: string;
        };
        Update: {
          created_at?: string;
          fraud_status?: string | null;
          gateway_reference?: string;
          gross_amount?: number | null;
          id?: string;
          kind?: string;
          payload?: NonNullable<Json>;
          payment_id?: string | null;
          status_code?: string | null;
          transaction_status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_events_payment_id_fkey";
            columns: ["payment_id"];
            isOneToOne: false;
            referencedRelation: "payments";
            referencedColumns: ["id"];
          },
        ];
      };
      payments: {
        Row: {
          amount: number;
          campaign_id: string | null;
          created_at: string;
          fee_amount: number;
          gateway: string;
          gateway_reference: string;
          id: string;
          order_id: string | null;
          order_payment_key: string | null;
          paid_at: string | null;
          purpose: string;
          redirect_url: string | null;
          snap_token: string | null;
          status: string;
          total_amount: number;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount?: number;
          campaign_id?: string | null;
          created_at?: string;
          fee_amount?: number;
          gateway?: string;
          gateway_reference: string;
          id?: string;
          order_id?: string | null;
          order_payment_key?: string | null;
          paid_at?: string | null;
          purpose: string;
          redirect_url?: string | null;
          snap_token?: string | null;
          status?: string;
          total_amount?: number;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          amount?: number;
          campaign_id?: string | null;
          created_at?: string;
          fee_amount?: number;
          gateway?: string;
          gateway_reference?: string;
          id?: string;
          order_id?: string | null;
          order_payment_key?: string | null;
          paid_at?: string | null;
          purpose?: string;
          redirect_url?: string | null;
          snap_token?: string | null;
          status?: string;
          total_amount?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payments_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payments_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payments_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      rate_card_packages: {
        Row: {
          created_at: string;
          delivery_days: number;
          description: string;
          id: string;
          name: string;
          output: string;
          price: number;
          rate_card_id: string;
          revision_limit: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          delivery_days: number;
          description: string;
          id?: string;
          name: string;
          output: string;
          price?: number;
          rate_card_id: string;
          revision_limit?: number;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          delivery_days?: number;
          description?: string;
          id?: string;
          name?: string;
          output?: string;
          price?: number;
          rate_card_id?: string;
          revision_limit?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "rate_card_packages_rate_card_id_fkey";
            columns: ["rate_card_id"];
            isOneToOne: false;
            referencedRelation: "rate_cards";
            referencedColumns: ["id"];
          },
        ];
      };
      rate_cards: {
        Row: {
          created_at: string;
          creator_id: string;
          description: string | null;
          id: string;
          status: string;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          creator_id: string;
          description?: string | null;
          id?: string;
          status?: string;
          title: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          creator_id?: string;
          description?: string | null;
          id?: string;
          status?: string;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "rate_cards_creator_id_fkey";
            columns: ["creator_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      ratecard_deliverable_validations: {
        Row: {
          created_at: string;
          deliverable_id: string;
          deliverable_version: number;
          evidence_url_snapshot: string;
          id: string;
          order_id: string;
          review_notes: string | null;
          reviewed_at: string;
          reviewed_by: string;
          source_snapshot: string;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          deliverable_id: string;
          deliverable_version: number;
          evidence_url_snapshot: string;
          id?: string;
          order_id: string;
          review_notes?: string | null;
          reviewed_at?: string;
          reviewed_by: string;
          source_snapshot: string;
          status: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          deliverable_id?: string;
          deliverable_version?: number;
          evidence_url_snapshot?: string;
          id?: string;
          order_id?: string;
          review_notes?: string | null;
          reviewed_at?: string;
          reviewed_by?: string;
          source_snapshot?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ratecard_deliverable_validations_deliverable_id_fkey";
            columns: ["deliverable_id"];
            isOneToOne: true;
            referencedRelation: "deliverables";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ratecard_deliverable_validations_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ratecard_deliverable_validations_reviewed_by_fkey";
            columns: ["reviewed_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      revisions: {
        Row: {
          created_at: string;
          id: string;
          message: string;
          order_id: string;
          requested_by: string;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          message: string;
          order_id: string;
          requested_by: string;
          status?: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          message?: string;
          order_id?: string;
          requested_by?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "revisions_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "revisions_requested_by_fkey";
            columns: ["requested_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      transactions: {
        Row: {
          amount: number;
          created_at: string;
          id: string;
          reference_id: string | null;
          reference_type: string | null;
          status: string;
          type: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount?: number;
          created_at?: string;
          id?: string;
          reference_id?: string | null;
          reference_type?: string | null;
          status?: string;
          type: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          id?: string;
          reference_id?: string | null;
          reference_type?: string | null;
          status?: string;
          type?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "transactions_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      umkm_profiles: {
        Row: {
          business_name: string;
          category: string;
          city: string | null;
          created_at: string;
          description: string | null;
          id: string;
          is_profile_completed: boolean;
          logo_url: string | null;
          tiktok: string | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          business_name: string;
          category?: string;
          city?: string | null;
          created_at?: string;
          description?: string | null;
          id?: string;
          is_profile_completed?: boolean;
          logo_url?: string | null;
          tiktok?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          business_name?: string;
          category?: string;
          city?: string | null;
          created_at?: string;
          description?: string | null;
          id?: string;
          is_profile_completed?: boolean;
          logo_url?: string | null;
          tiktok?: string | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "umkm_profiles_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      user_files: {
        Row: {
          bucket_id: string;
          created_at: string;
          deleted_at: string | null;
          file_name: string;
          id: string;
          mime_type: string;
          shared_with_order_id: string | null;
          size_bytes: number;
          status: string;
          storage_file_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          bucket_id: string;
          created_at?: string;
          deleted_at?: string | null;
          file_name: string;
          id?: string;
          mime_type: string;
          shared_with_order_id?: string | null;
          size_bytes: number;
          status?: string;
          storage_file_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          bucket_id?: string;
          created_at?: string;
          deleted_at?: string | null;
          file_name?: string;
          id?: string;
          mime_type?: string;
          shared_with_order_id?: string | null;
          size_bytes?: number;
          status?: string;
          storage_file_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "user_files_shared_with_order_id_fkey";
            columns: ["shared_with_order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "user_files_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      user_storage_usage: {
        Row: {
          created_at: string;
          file_count: number;
          id: string;
          quota_bytes: number;
          updated_at: string;
          used_bytes: number;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          file_count?: number;
          id?: string;
          quota_bytes?: number;
          updated_at?: string;
          used_bytes?: number;
          user_id: string;
        };
        Update: {
          created_at?: string;
          file_count?: number;
          id?: string;
          quota_bytes?: number;
          updated_at?: string;
          used_bytes?: number;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "user_storage_usage_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      users: {
        Row: {
          address: string | null;
          created_at: string;
          email: string;
          email_verified_at: string | null;
          id: string;
          kyc_status: string;
          kyc_verified_at: string | null;
          phone: string | null;
          role: string;
          status: string;
          suspended_at: string | null;
          tos_accepted_at: string | null;
          tos_version: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          address?: string | null;
          created_at?: string;
          email: string;
          email_verified_at?: string | null;
          id: string;
          kyc_status?: string;
          kyc_verified_at?: string | null;
          phone?: string | null;
          role: string;
          status?: string;
          suspended_at?: string | null;
          tos_accepted_at?: string | null;
          tos_version?: string | null;
          updated_at?: string;
        };
        Update: {
          address?: string | null;
          created_at?: string;
          email?: string;
          email_verified_at?: string | null;
          id?: string;
          kyc_status?: string;
          kyc_verified_at?: string | null;
          phone?: string | null;
          role?: string;
          status?: string;
          suspended_at?: string | null;
          tos_accepted_at?: string | null;
          tos_version?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      wallets: {
        Row: {
          balance: number;
          created_at: string;
          id: string;
          pending_balance: number;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          balance?: number;
          created_at?: string;
          id?: string;
          pending_balance?: number;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          balance?: number;
          created_at?: string;
          id?: string;
          pending_balance?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wallets_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      withdrawals: {
        Row: {
          account_name: string;
          account_number: string;
          admin_note: string | null;
          amount: number;
          created_at: string;
          failure_reason: string | null;
          id: string;
          iris_reference: string | null;
          kyc_status: string | null;
          payout_method: string;
          processed_at: string | null;
          processed_by: string | null;
          processing_at: string | null;
          provider_name: string;
          requester_role: string | null;
          reversed_at: string | null;
          source_origin: string | null;
          status: string;
          transfer_reference: string | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          account_name: string;
          account_number: string;
          admin_note?: string | null;
          amount?: number;
          created_at?: string;
          failure_reason?: string | null;
          id?: string;
          iris_reference?: string | null;
          kyc_status?: string | null;
          payout_method: string;
          processed_at?: string | null;
          processed_by?: string | null;
          processing_at?: string | null;
          provider_name: string;
          requester_role?: string | null;
          reversed_at?: string | null;
          source_origin?: string | null;
          status?: string;
          transfer_reference?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          account_name?: string;
          account_number?: string;
          admin_note?: string | null;
          amount?: number;
          created_at?: string;
          failure_reason?: string | null;
          id?: string;
          iris_reference?: string | null;
          kyc_status?: string | null;
          payout_method?: string;
          processed_at?: string | null;
          processed_by?: string | null;
          processing_at?: string | null;
          provider_name?: string;
          requester_role?: string | null;
          reversed_at?: string | null;
          source_origin?: string | null;
          status?: string;
          transfer_reference?: string | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "withdrawals_processed_by_fkey";
            columns: ["processed_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "withdrawals_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      finance_reconciliation: {
        Row: {
          balance: number;
          diff: number | null;
          ledger_balance: number | null;
          user_id: string;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "wallets_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Functions: {
      accept_offer: {
        Args: { p_creator_id: string; p_offer_id: string; p_tos_version: string };
        Returns: Json;
      };
      accept_tos: { Args: { p_user_id: string; p_version: string }; Returns: Json };
      admin_ratecard_deliverable_queue: {
        Args: { p_limit?: number };
        Returns: {
          amount: number;
          creator_display_name: string;
          creator_id: string;
          deliverable_id: string;
          file_url: string;
          notes: string;
          order_id: string;
          package_name_snapshot: string;
          source: string;
          submitted_at: string;
          umkm_business_name: string;
          umkm_id: string;
          version: number;
        }[];
      };
      admin_refund_escrow: {
        Args: { p_admin_id: string; p_order_id: string; p_reason: string };
        Returns: Json;
      };
      admin_review_appeal: {
        Args: { p_admin_id: string; p_appeal_id: string; p_decision: string; p_note?: string };
        Returns: Json;
      };
      admin_stuck_escrow_queue: { Args: never; Returns: Json };
      admin_suspend_user: {
        Args: { p_admin_id: string; p_reason: string; p_status: string; p_user_id: string };
        Returns: Json;
      };
      admin_unsuspend_user: {
        Args: { p_admin_id: string; p_note?: string; p_user_id: string };
        Returns: Json;
      };
      admin_verify_kyc: { Args: { p_admin_id: string; p_user_id: string }; Returns: Json };
      apply_payment_paid: {
        Args: { p_gateway_reference: string; p_gross_amount: number; p_payment_id: string };
        Returns: Json;
      };
      approve_deliverable: {
        Args: { p_deliverable_id: string; p_order_id?: string; p_umkm_id: string };
        Returns: Json;
      };
      attach_payment_gateway: {
        Args: { p_payment_id: string; p_redirect_url: string; p_snap_token: string };
        Returns: boolean;
      };
      cancel_order: { Args: { p_order_id: string; p_umkm_id: string }; Returns: Json };
      cancel_payment: {
        Args: { p_gateway_confirmed?: boolean; p_payment_id: string; p_user_id: string };
        Returns: Json;
      };
      claim_campaign: { Args: { p_campaign_id: string; p_creator_id: string }; Returns: Json };
      confirm_user_file: {
        Args: {
          p_file_name: string;
          p_path: string;
          p_shared_with_order_id?: string;
          p_user_id: string;
        };
        Returns: {
          bucket_id: string;
          created_at: string;
          deleted_at: string | null;
          file_name: string;
          id: string;
          mime_type: string;
          shared_with_order_id: string | null;
          size_bytes: number;
          status: string;
          storage_file_id: string;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: "*";
          to: "user_files";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_appeal: {
        Args: { p_action_ref?: string; p_evidence?: string; p_reason: string; p_user_id: string };
        Returns: Json;
      };
      create_campaign_draft: {
        Args: { p_asset?: Json; p_brief?: Json; p_campaign: Json; p_umkm_id: string };
        Returns: {
          budget: number;
          category: string;
          claim_limit: number;
          created_at: string;
          description: string | null;
          id: string;
          platforms: string[];
          published_at: string | null;
          remaining_budget: number;
          reward_per_1000_views: number;
          spent_amount: number;
          status: string;
          submission_days: number;
          thumbnail_url: string;
          title: string;
          total_claims: number;
          type: string;
          umkm_id: string;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "campaigns";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_conversation: { Args: { p_creator_id: string; p_umkm_id: string }; Returns: string };
      create_offer: {
        Args: {
          p_conversation_id: string;
          p_creator_id?: string;
          p_deadline: string;
          p_description: string;
          p_package_id?: string;
          p_price: number;
          p_revision_limit: number;
          p_title: string;
          p_umkm_id: string;
        };
        Returns: Json;
      };
      create_payment: {
        Args: {
          p_amount: number;
          p_campaign_id?: string;
          p_fee_rate?: number;
          p_order_id?: string;
          p_purpose: string;
          p_user_id: string;
        };
        Returns: Json;
      };
      creator_create_rate_card: {
        Args: {
          p_creator_id: string;
          p_delivery_days: number;
          p_description: string;
          p_name: string;
          p_output: string;
          p_price: number;
          p_revision_limit: number;
          p_status: string;
        };
        Returns: Json;
      };
      creator_dashboard_summary: { Args: { p_user_id: string }; Returns: Json };
      creator_delete_rate_card: {
        Args: { p_creator_id: string; p_package_id?: string; p_rate_card_id: string };
        Returns: boolean;
      };
      creator_directory_page: { Args: { p_cursor?: string; p_limit: number }; Returns: Json };
      creator_negotiation_rows: {
        Args: { p_conversation_id?: string; p_user_id: string };
        Returns: {
          conversation: Json;
          deliverable: Json;
          escrow: Json;
          offer: Json;
          order: Json;
          package: Json;
          umkm: Json;
          unread_count: number;
          validation: Json;
        }[];
      };
      creator_starting_prices: {
        Args: { p_creator_ids: string[] };
        Returns: {
          creator_id: string;
          starting_price: number;
        }[];
      };
      creator_update_rate_card_package: {
        Args: {
          p_creator_id: string;
          p_delivery_days: number;
          p_description: string;
          p_name: string;
          p_output: string;
          p_package_id: string;
          p_price: number;
          p_rate_card_id: string;
          p_revision_limit: number;
          p_status?: string;
        };
        Returns: Json;
      };
      credit_campaign_reward: { Args: { p_submission_id: string }; Returns: Json };
      delete_notification: { Args: { p_id: string; p_user_id: string }; Returns: boolean };
      delete_offer: { Args: { p_offer_id: string; p_umkm_id: string }; Returns: boolean };
      delete_user_file: {
        Args: { p_file_id: string; p_user_id: string };
        Returns: {
          bucket_id: string;
          created_at: string;
          deleted_at: string | null;
          file_name: string;
          id: string;
          mime_type: string;
          shared_with_order_id: string | null;
          size_bytes: number;
          status: string;
          storage_file_id: string;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: "*";
          to: "user_files";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      get_fee_rate: { Args: Record<PropertyKey, never>; Returns: number };
      hit_otp_rate_limit: {
        Args: {
          p_email: string;
          p_ip: string;
          p_key: string;
          p_max: number;
          p_window_seconds: number;
        };
        Returns: {
          blocked: boolean;
          retry_after_seconds: number;
        }[];
      };
      mark_conversation_read: {
        Args: { p_conversation_id: string; p_user_id: string };
        Returns: number;
      };
      mark_notifications_read: { Args: { p_ids: string[]; p_user_id: string }; Returns: number };
      mark_payment_status: { Args: { p_payment_id: string; p_status: string }; Returns: Json };
      provision_user: {
        Args: {
          p_display_name?: string;
          p_email: string;
          p_email_verified?: boolean;
          p_phone?: string;
          p_role: string;
          p_user_id: string;
        };
        Returns: {
          address: string | null;
          created_at: string;
          email: string;
          email_verified_at: string | null;
          id: string;
          kyc_status: string;
          kyc_verified_at: string | null;
          phone: string | null;
          role: string;
          status: string;
          suspended_at: string | null;
          tos_accepted_at: string | null;
          tos_version: string | null;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "users";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      publish_campaign: { Args: { p_campaign_id: string; p_umkm_id: string }; Returns: string };
      record_fraud_check: {
        Args: { p_reason: string; p_result: string; p_score: number; p_submission_id: string };
        Returns: undefined;
      };
      record_payment_event: {
        Args: {
          p_fraud_status?: string;
          p_gateway_reference: string;
          p_gross_amount?: number;
          p_kind: string;
          p_payload?: Json;
          p_status_code?: string;
          p_transaction_status: string;
        };
        Returns: Json;
      };
      refund_campaign_budget: { Args: { p_campaign_id: string }; Returns: Json };
      refund_escrow: { Args: { p_order_id: string; p_reason?: string }; Returns: Json };
      reject_offer: { Args: { p_creator_id: string; p_offer_id: string }; Returns: Json };
      release_escrow: { Args: { p_order_id: string }; Returns: Json };
      request_revision: {
        Args: { p_message: string; p_order_id: string; p_umkm_id: string };
        Returns: Json;
      };
      request_withdrawal: {
        Args: {
          p_account_name: string;
          p_account_number: string;
          p_advanced_guards?: boolean;
          p_amount: number;
          p_cooling_days?: number;
          p_kyc_threshold?: number;
          p_minimum?: number;
          p_payout_method: string;
          p_per_day_limit?: number;
          p_provider_name: string;
          p_request_key: string;
          p_source_origin?: string;
          p_tos_version: string;
          p_user_id: string;
        };
        Returns: Json;
      };
      review_ratecard_deliverable: {
        Args: {
          p_admin_id: string;
          p_decision: string;
          p_deliverable_id: string;
          p_notes?: string;
        };
        Returns: Json;
      };
      review_submission: {
        Args: {
          p_as_admin?: boolean;
          p_decision: string;
          p_note?: string;
          p_observation_hours?: number;
          p_reviewer_id: string;
          p_submission_id: string;
          p_views?: number;
        };
        Returns: Json;
      };
      send_message: {
        Args: { p_content: string; p_conversation_id: string; p_sender_id: string };
        Returns: Json;
      };
      set_conversation_archived: {
        Args: { p_archived: boolean; p_conversation_id: string; p_user_id: string };
        Returns: Json;
      };
      set_notification_read: {
        Args: { p_id: string; p_is_read: boolean; p_user_id: string };
        Returns: boolean;
      };
      submit_campaign_proof: {
        Args: {
          p_campaign_id: string;
          p_caption?: string;
          p_claim_id: string;
          p_creator_id: string;
          p_platform: string;
          p_post_url: string;
        };
        Returns: Json;
      };
      submit_deliverable: {
        Args: {
          p_creator_id: string;
          p_file_id?: string;
          p_file_url: string;
          p_notes?: string;
          p_order_id: string;
          p_source: string;
        };
        Returns: Json;
      };
      transition_withdrawal: {
        Args: {
          p_action: string;
          p_admin_id: string;
          p_admin_note?: string;
          p_failure_reason?: string;
          p_transfer_reference?: string;
          p_withdrawal_id: string;
        };
        Returns: Json;
      };
      umkm_dashboard_summary: { Args: { p_umkm_id: string }; Returns: Json };
      umkm_finance_summary: { Args: { p_umkm_id: string }; Returns: Json };
      umkm_negotiation_context: {
        Args: { p_conversation_id?: string; p_umkm_id: string };
        Returns: Json;
      };
      umkm_ratecard_review_context: {
        Args: { p_order_id?: string; p_umkm_id: string };
        Returns: Json;
      };
      unclaim_campaign: {
        Args: { p_campaign_id?: string; p_claim_id: string; p_creator_id: string };
        Returns: Json;
      };
      update_profile: { Args: { p_patch: Json; p_user_id: string }; Returns: Json };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {},
  },
} as const;
