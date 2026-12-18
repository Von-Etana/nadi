const supabase = require('../utils/supabase');
const { sendEmail } = require('./email');
const { sendSMS } = require('./sms');
const logger = require('../utils/logger');

// Check if current time falls within quiet hours.
// Handles overnight ranges (e.g. 22:00 - 07:00) correctly.
function isQuietHours(quietHoursConfig) {
  if (!quietHoursConfig?.enabled) return false;

  const now = new Date();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  
  const [startH, startM] = quietHoursConfig.start.split(':').map(Number);
  const [endH, endM] = quietHoursConfig.end.split(':').map(Number);
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  if (startMinutes <= endMinutes) {
    // Same-day range (e.g., 09:00 - 17:00)
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  } else {
    // Overnight range (e.g., 22:00 - 07:00)
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
}

// Create notification
const createNotification = async ({
  user,
  user_id,
  type,
  title,
  message,
  relatedTo,
  related_to,
  action,
  channels = { inApp: true },
  priority = 'normal'
}) => {
  try {
    const targetUserId = typeof user === 'object' ? user?.id : (user || user_id);
    const targetRelated = relatedTo || related_to;

    if (!targetUserId) {
      logger.warn('createNotification called without a valid target user ID');
      return { success: false, error: 'Missing target user ID' };
    }

    // Get user preferences
    const { data: preferences } = await supabase
      .from('notification_preferences')
      .select('*')
      .eq('user_id', targetUserId)
      .maybeSingle();
    
    // Check quiet hours — suppress non-inApp channels during quiet hours
    if (isQuietHours(preferences?.quiet_hours)) {
      channels = { ...channels, email: false, sms: false, push: false };
    }

    // Create in-app notification
    if (channels.inApp) {
      const { error: insertErr } = await supabase
        .from('notifications')
        .insert({
          user_id: targetUserId,
          type,
          title,
          message,
          related_to: targetRelated,
          action,
          channels,
          priority
        });
      if (insertErr) {
        logger.error('In-app notification insert error:', insertErr);
      }
    }

    // Send email/SMS notification if configured (supports both nested and flat preference schemas)
    const prefsObj = preferences?.preferences || {};
    const prefVal = prefsObj?.[type];
    const flatToggle = type === 'transaction' || type === 'wallet'
      ? prefsObj.transactionAlerts
      : type === 'security'
        ? prefsObj.securityAlerts
        : type === 'promotion' || type === 'marketing'
          ? prefsObj.promotionalEmails
          : undefined;
    const emailPref = prefVal?.email !== false && flatToggle !== false;
    const smsPref = prefVal?.sms !== false && flatToggle !== false;

    if ((channels.email && emailPref) || (channels.sms && smsPref)) {
      const { data: userRecord } = await supabase
        .from('users')
        .select('email, phone')
        .eq('id', targetUserId)
        .maybeSingle();

      if (userRecord) {
        if (channels.email && emailPref && userRecord.email) {
          await sendEmail({
            to: userRecord.email,
            subject: title,
            template: 'notification',
            data: { title, message }
          }).catch(err => logger.error('Email notification failed:', err));
        }

        if (channels.sms && smsPref && userRecord.phone) {
          await sendSMS({
            to: userRecord.phone,
            message: `${title}: ${message}`
          }).catch(err => logger.error('SMS notification failed:', err));
        }
      }
    }

    return { success: true };
  } catch (error) {
    logger.error('Create notification error:', error);
    return { success: false, error: error.message };
  }
};

// Send bulk notifications (for admins)
const sendBulkNotifications = async ({
  users,
  type,
  title,
  message,
  channels = { inApp: true }
}) => {
  try {
    const notifications = users.map(user => ({
      user_id: user,
      type,
      title,
      message,
      channels,
      status: 'pending'
    }));

    await supabase.from('notifications').insert(notifications);

    return { success: true, count: users.length };
  } catch (error) {
    logger.error('Bulk notification error:', error);
    return { success: false, error: error.message };
  }
};

module.exports = {
  createNotification,
  sendBulkNotifications
};
